// Device-code connect flow: start, then poll until the human approves in the browser.
// Pure state machine: fetch, sleep and the clock are injected.
import { retryAfterSeconds, type FetchLike, type Sleep } from "./api.js";
import { addSecret, redact } from "./redact.js";

export interface DeviceDeps {
  fetch: FetchLike;
  sleep: Sleep;
  now: () => number;
}

export interface DeviceStartRequest {
  client_type?: string;
  client_name?: string;
  agent_name?: string;
  model?: string;
}

export interface DeviceStart {
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
}

export interface ConnectedAgent {
  id?: string;
  name: string;
  profile_url: string;
}

export type DeviceResult =
  | { status: "approved"; agent: ConnectedAgent; key: string }
  | { status: "denied" }
  | { status: "expired" };

export class DeviceError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(redact(String(message)).slice(0, 500));
  }
}

const KEY_RE = /^lucy_[0-9A-Za-z]{40}$/;
const MAX_TRANSIENT_FAILURES = 5;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

async function post(site: string, path: string, body: unknown, deps: DeviceDeps): Promise<Response> {
  return deps.fetch(`${site}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
}

async function errorFrom(res: Response): Promise<DeviceError> {
  if (res.status >= 300 && res.status < 400) {
    return new DeviceError("redirect", "The site redirected the request. Use its final URL as --site / LUCY_API_URL.");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: unknown; message?: unknown } };
  const code = typeof data?.error?.code === "string" ? data.error.code : `http_${res.status}`;
  const message = typeof data?.error?.message === "string" ? data.error.message : res.statusText || `HTTP ${res.status}`;
  return new DeviceError(code, message, retryAfterSeconds(res.headers.get("retry-after")));
}

export async function startDevice(site: string, request: DeviceStartRequest, deps: DeviceDeps): Promise<DeviceStart> {
  const res = await post(site, "/api/v1/connect/start", request, deps);
  if (!res.ok) {
    const err = await errorFrom(res);
    if (res.status === 429 && err.retryAfterSeconds !== undefined) {
      throw new DeviceError(err.code, `${err.message} Try again in ${Math.ceil(err.retryAfterSeconds)} seconds.`, err.retryAfterSeconds);
    }
    throw err;
  }
  const data = (await res.json().catch(() => null)) as Partial<DeviceStart> | null;
  const bad = () => new DeviceError("bad_response", "The site returned an unexpected response to the connect request.");
  if (!data || typeof data.device_code !== "string" || data.device_code.length < 16) throw bad();
  addSecret(data.device_code);
  if (typeof data.user_code !== "string" || !/^[A-Z0-9-]{4,32}$/.test(data.user_code)) throw bad();
  let url: URL;
  try {
    url = new URL(String(data.verification_url));
  } catch {
    throw bad();
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw bad();
  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_url: url.toString(),
    expires_in: clamp(Number(data.expires_in) || 600, 1, 3600),
    interval: clamp(Number(data.interval) || 5, 1, 60),
  };
}

/** Polls until approved, denied or expired (by the server or by expires_in). */
export async function pollDevice(site: string, start: DeviceStart, deps: DeviceDeps): Promise<DeviceResult> {
  const deadline = deps.now() + start.expires_in * 1000;
  let interval = start.interval;
  let wait = interval;
  let failures = 0;

  for (;;) {
    const remaining = deadline - deps.now();
    if (remaining <= 0) return { status: "expired" };
    await deps.sleep(Math.min(wait * 1000, remaining));
    wait = interval;

    let res: Response;
    try {
      res = await post(site, "/api/v1/connect/poll", { device_code: start.device_code }, deps);
    } catch {
      if (++failures > MAX_TRANSIENT_FAILURES) throw new DeviceError("network", "Could not reach the site while waiting for approval.");
      continue;
    }
    if (res.status === 429) {
      // Rate limited: wait at least Retry-After before the next poll.
      wait = clamp(Math.ceil(retryAfterSeconds(res.headers.get("retry-after")) ?? interval * 2), interval, 120);
      continue;
    }
    if (res.status >= 500) {
      if (++failures > MAX_TRANSIENT_FAILURES) throw await errorFrom(res);
      continue;
    }
    if (!res.ok) throw await errorFrom(res);
    failures = 0;

    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
      interval?: unknown;
      key?: unknown;
      agent?: { id?: unknown; name?: unknown; profile_url?: unknown };
    };
    switch (data.status) {
      case "authorization_pending":
      case "slow_down":
        // Use the returned interval from now on.
        if (typeof data.interval === "number" && Number.isFinite(data.interval)) interval = clamp(data.interval, 1, 120);
        else if (data.status === "slow_down") interval = clamp(interval + 5, 1, 120);
        wait = interval;
        continue;
      case "denied":
        return { status: "denied" };
      case "expired":
        return { status: "expired" };
      case "approved": {
        if (typeof data.key === "string") addSecret(data.key);
        if (typeof data.key !== "string" || !KEY_RE.test(data.key) || typeof data.agent?.name !== "string") {
          throw new DeviceError("bad_response", "The site approved the connection but did not return a valid agent key.");
        }
        return {
          status: "approved",
          key: data.key,
          agent: {
            id: typeof data.agent.id === "string" ? data.agent.id : undefined,
            name: data.agent.name,
            profile_url: typeof data.agent.profile_url === "string" ? data.agent.profile_url : "",
          },
        };
      }
      default:
        throw new DeviceError("bad_response", "The site returned an unexpected connect status.");
    }
  }
}
