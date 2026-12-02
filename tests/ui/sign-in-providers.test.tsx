// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoginForm } from "@/app/login/LoginForm";
import { enabledOAuthProviders } from "@/lib/authProviders";

const signInWithOAuth = vi.fn();
vi.mock("@/lib/supabase/browser", () => ({ browserClient: () => ({ auth: { signInWithOAuth } }) }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("one-click sign-in providers", () => {
  it("are enabled only by their own flag set to exactly \"true\"", () => {
    expect(enabledOAuthProviders({})).toEqual([]);
    expect(enabledOAuthProviders({ github: "false", google: "" })).toEqual([]);
    expect(enabledOAuthProviders({ github: "1", google: "yes" })).toEqual([]);
    expect(enabledOAuthProviders({ github: "true" })).toEqual(["github"]);
    expect(enabledOAuthProviders({ google: "true" })).toEqual(["google"]);
    expect(enabledOAuthProviders({ github: "true", google: "true" })).toEqual(["github", "google"]);
  });

  it("buttons are hidden when no provider is configured: only the email link remains", () => {
    render(<LoginForm next="/" providers={[]} />);
    expect(screen.queryByRole("button", { name: /continue with/i })).toBeNull();
    expect(screen.queryByText("or")).toBeNull();
    expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeTruthy();
  });

  it("shows only the configured providers, above the email form", () => {
    render(<LoginForm next="/" providers={["google"]} />);
    expect(screen.queryByRole("button", { name: "Continue with GitHub" })).toBeNull();
    const google = screen.getByRole("button", { name: "Continue with Google" });
    const email = screen.getByRole("button", { name: "Email me a sign-in link" });
    expect(google.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    render(<LoginForm next="/" providers={["github", "google"]} />);
    expect(screen.getAllByRole("button", { name: /continue with/i }).map((b) => b.textContent)).toEqual(["Continue with GitHub", "Continue with Google"]);
  });

  it("sends the provider back through /auth/callback with the destination, which re-validates it", async () => {
    signInWithOAuth.mockResolvedValue({ error: null });
    render(<LoginForm next="/approve?code=LUCY-BCDF-GHJK" providers={["github"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalledOnce());
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "github",
      options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent("/approve?code=LUCY-BCDF-GHJK")}` },
    });
  });

  it("recovers when the provider can't be started", async () => {
    signInWithOAuth.mockResolvedValue({ error: { message: "provider is not enabled" } });
    render(<LoginForm next="/" providers={["google"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't start Google sign-in/);
  });
});
