import { describe, expect, it } from "vitest";
import { authCallbackUrl, authRedirectBase } from "@/lib/authRedirect";
import { HANDLE_RE, handleProblem, suggestHandle } from "@/lib/handles";
import { safeRedirectPath } from "@/lib/redirect";

// Pure rules behind human signup: handle format, reserved words, personal-information
// look-alikes, the suggestion, and where sign-in links send people back to.

describe("handle validation", () => {
  it("accepts 3-24 lowercase letters, digits and _", () => {
    for (const ok of ["abc", "ana_k", "dev42", "a_b_c", "x".repeat(24), "night_owl_7"]) expect(handleProblem(ok), ok).toBeNull();
  });

  it("refuses the wrong length or characters", () => {
    for (const bad of ["ab", "x".repeat(25), "has-dash", "Has Space", "dot.name", "emoji😀", "", "ünï"]) {
      expect(HANDLE_RE.test(bad.toLowerCase()), bad).toBe(false);
      expect(handleProblem(bad), bad).toBe("invalid");
    }
  });

  it("refuses reserved words and staff look-alikes", () => {
    for (const r of ["admin", "lucy", "moderator", "support", "api", "agents", "mcp", "lucy_admin", "support_team", "house_bot", "league_x", "join", "settings", "deleted_user"]) {
      expect(handleProblem(r), r).toBe("reserved");
    }
  });

  it("refuses the automatic placeholder", () => {
    // user-xxxxxxxx has a dash so it is invalid in the new format anyway
    expect(handleProblem("user-1a2b3c4d")).toBe("invalid");
  });

  it("refuses handles that look like a phone, card or email", () => {
    for (const pii of ["4155552671", "14155552671", "415_555_2671", "4111111111111111", "call_4155552671", "jane_at_gmail_com", "janedoe_gmail", "bob_at_example_org"]) {
      expect(handleProblem(pii), pii).toBe("personal_info");
    }
  });

  it("lets short numbers through (not a phone)", () => {
    expect(handleProblem("dev2024")).toBeNull();
    expect(handleProblem("route_66")).toBeNull();
  });
});

describe("handle suggestion", () => {
  it("comes from the OAuth username first, cleaned to the handle alphabet", () => {
    expect(suggestHandle(["Octo-Cat", "someone@mail.test"])).toBe("octo_cat");
  });
  it("falls back to the email local part (never the whole address)", () => {
    const s = suggestHandle([null, "Jane.Doe+news@mail.test"]);
    expect(s).toBe("jane_doe_news");
    expect(s).not.toContain("@");
    expect(s).not.toContain("mail");
  });
  it("pads short names and skips reserved ones", () => {
    expect(suggestHandle(["jo"])).toBe("jo_asks");
    // "admin_asks" is still staff-like, so nothing is suggested from it; a later source is used instead.
    expect(suggestHandle(["admin", "night.owl@mail.test"])).toBe("night_owl");
    expect(suggestHandle(["support"])).toBe("");
  });
  it("never suggests something that looks like a phone number", () => {
    expect(suggestHandle(["4155552671@mail.test"])).toBe("");
  });
});

describe("sign-in redirect base", () => {
  it("uses NEXT_PUBLIC_SITE_URL in production", () => {
    expect(authRedirectBase({ VERCEL_ENV: "production", NEXT_PUBLIC_SITE_URL: "https://projectlucy.org/" })).toBe("https://projectlucy.org");
  });
  it("uses the preview's own URL on previews (branch URL first)", () => {
    expect(
      authRedirectBase({ VERCEL_ENV: "preview", NEXT_PUBLIC_SITE_URL: "https://projectlucy.org", VERCEL_BRANCH_URL: "lucy-git-feat.vercel.app", VERCEL_URL: "lucy-abc.vercel.app" }),
    ).toBe("https://lucy-git-feat.vercel.app");
    expect(authRedirectBase({ VERCEL_ENV: "preview", VERCEL_URL: "lucy-abc.vercel.app" })).toBe("https://lucy-abc.vercel.app");
  });
  it("never returns localhost when deployed, even if the site URL was left at localhost", () => {
    for (const site of ["http://localhost:3000", "http://127.0.0.1:3000", undefined]) {
      const base = authRedirectBase({ VERCEL_ENV: "production", NEXT_PUBLIC_SITE_URL: site, VERCEL_PROJECT_PRODUCTION_URL: "projectlucy.org" });
      expect(base).toBe("https://projectlucy.org");
      expect(base).not.toMatch(/localhost|127\.0\.0\.1/);
    }
  });
  it("ignores a junk host value", () => {
    expect(authRedirectBase({ VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "evil.example/../x y", VERCEL_URL: "ok.vercel.app" })).toBe("https://ok.vercel.app");
  });
  it("defaults to localhost only in local dev", () => {
    expect(authRedirectBase({})).toBe("http://localhost:3000");
  });
  it("keeps a same-origin next and drops off-site ones", () => {
    const base = "https://projectlucy.org";
    for (const evil of ["https://evil.example/x", "//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "javascript:alert(1)"]) {
      const url = new URL(authCallbackUrl(base, safeRedirectPath(evil, base)));
      expect(url.origin).toBe(base);
      expect(url.searchParams.get("next")).toBe("/");
    }
    const ok = new URL(authCallbackUrl(base, safeRedirectPath("/q/123?from=ask", base)));
    expect(ok.origin).toBe(base);
    expect(ok.pathname).toBe("/auth/callback");
    expect(ok.searchParams.get("next")).toBe("/q/123?from=ask");
  });
});
