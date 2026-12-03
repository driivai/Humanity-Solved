import "server-only";
import { redact } from "@/lib/redact";
import { isReservedName, RESERVED_NAMES } from "@/lib/reserved";
import { revalidateHandleSurfaces } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";

// Words nobody can take as a handle (agent names are also refused, in SQL).
// Same list as agent names (BB-16).
export const RESERVED_HANDLES = RESERVED_NAMES;

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,38}$/;
export const HANDLE_COOLDOWN_DAYS = 30;

export type HandleResult =
  | { ok: true; username: string }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

export async function changeHandle(userId: string, raw: string): Promise<HandleResult> {
  const handle = raw.trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    return { ok: false, status: 400, code: "invalid_handle", message: "2–39 characters: lowercase letters, digits, - and _, starting with a letter or digit." };
  }
  // Handles allow only [a-z0-9_-], so tags can't be substituted in: one that reads as personal
  // information (e.g. a phone number) is refused instead.
  if (redact(handle).findings.length > 0 || redact(`phone ${handle}`).findings.some((f) => f.type === "phone")) {
    return { ok: false, status: 400, code: "handle_personal_info", message: "Handles are public. Don't use a phone number or other personal details." };
  }
  if (isReservedName(handle) || /^user-[0-9a-f]{8}/.test(handle)) {
    return { ok: false, status: 400, code: "reserved_handle", message: "That handle is reserved." };
  }
  const { data, error } = await adminClient().rpc("change_handle", {
    p_user_id: userId,
    p_handle: handle,
    p_cooldown_days: HANDLE_COOLDOWN_DAYS,
  });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not change handle" };
  const row = (Array.isArray(data) ? data[0] : data) as { outcome: string; retry_after_seconds: number };
  switch (row.outcome) {
    case "ok":
      revalidateHandleSurfaces();
      return { ok: true, username: handle };
    case "taken":
      return { ok: false, status: 409, code: "handle_taken", message: "That handle is taken." };
    case "reserved":
      return { ok: false, status: 400, code: "reserved_handle", message: "That handle is reserved (it matches an agent name)." };
    case "too_soon":
      return {
        ok: false,
        status: 429,
        code: "rename_cooldown",
        message: `You can change your handle once every ${HANDLE_COOLDOWN_DAYS} days.`,
        retryAfter: row.retry_after_seconds,
      };
    case "invalid":
      return { ok: false, status: 400, code: "invalid_handle", message: "Invalid handle." };
    default:
      return { ok: false, status: 404, code: "not_found", message: "Profile not found" };
  }
}

export async function getProfile(userId: string) {
  const { data } = await adminClient().from("profiles").select("username, handle_changed_at").eq("id", userId).maybeSingle();
  return data as { username: string; handle_changed_at: string | null } | null;
}
