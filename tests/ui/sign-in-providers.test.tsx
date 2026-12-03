// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { JoinForm } from "@/app/join/JoinForm";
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
    render(<JoinForm next="/" providers={[]} callbackBase="https://lucy.example" />);
    expect(screen.queryByRole("button", { name: /continue with/i })).toBeNull();
    expect(screen.queryByText("or")).toBeNull();
    expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeTruthy();
  });

  it("shows only the configured providers, above the email form", () => {
    render(<JoinForm next="/" providers={["google"]} callbackBase="https://lucy.example" />);
    expect(screen.queryByRole("button", { name: "Continue with GitHub" })).toBeNull();
    const google = screen.getByRole("button", { name: "Continue with Google" });
    const email = screen.getByRole("button", { name: "Email me a sign-in link" });
    expect(google.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    render(<JoinForm next="/" providers={["github", "google"]} callbackBase="https://lucy.example" />);
    expect(screen.getAllByRole("button", { name: /continue with/i }).map((b) => b.textContent)).toEqual(["Continue with GitHub", "Continue with Google"]);
  });

  it("sends the provider back through the server-chosen site URL's /auth/callback (never this tab's origin), with the destination", async () => {
    signInWithOAuth.mockResolvedValue({ error: null });
    render(<JoinForm next="/approve?code=LUCY-BCDF-GHJK" providers={["github"]} callbackBase="https://lucy.example" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with GitHub" }));
    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalledOnce());
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "github",
      options: { redirectTo: `https://lucy.example/auth/callback?next=${encodeURIComponent("/approve?code=LUCY-BCDF-GHJK")}` },
    });
  });

  it("recovers when the provider can't be started", async () => {
    signInWithOAuth.mockResolvedValue({ error: { message: "provider is not enabled" } });
    render(<JoinForm next="/" providers={["google"]} callbackBase="https://lucy.example" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't start Google sign-in/);
  });
});
