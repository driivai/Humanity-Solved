import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovePanel, type ApproveView } from "@/components/connect/ApprovePanel";
import { claimsToBeLucy, displayClientName, mayUseLucyName, redirectTrust, VERIFIED_APP_REDIRECTS, VERIFIED_REDIRECT_HOSTS } from "@/lib/oauthMetadata";

// F6: dynamic client registration lets any app pick its own name, so the consent page leads with
// where access is delivered, badges clients we don't know, and no client may call itself Lucy.

describe("redirectTrust (which clients are verified)", () => {
  it("verifies only the exact documented redirect hosts of known clients", () => {
    expect(redirectTrust("https://claude.ai/api/mcp/auth_callback")).toEqual({ kind: "verified", returnsTo: "claude.ai", knownClient: "Claude" });
    expect(redirectTrust("https://claude.com/api/mcp/auth_callback")).toMatchObject({ kind: "verified", returnsTo: "claude.com" });
    expect(redirectTrust("https://chatgpt.com/connector_platform_oauth_redirect")).toEqual({ kind: "verified", returnsTo: "chatgpt.com", knownClient: "ChatGPT" });
    expect(redirectTrust("https://vscode.dev/redirect")).toMatchObject({ kind: "verified", knownClient: "Visual Studio Code" });
    expect(redirectTrust("cursor://anysphere.cursor-mcp/oauth/callback")).toMatchObject({ kind: "verified", knownClient: "Cursor" });
    expect(redirectTrust("cursor://anysphere.cursor-retrieval/oauth/user-x/callback")).toMatchObject({ kind: "verified", knownClient: "Cursor" });
    // The list is short, lowercase, and has no wildcard entries.
    for (const host of Object.keys(VERIFIED_REDIRECT_HOSTS)) expect(host).toMatch(/^[a-z0-9.-]+\.[a-z]+$/);
    for (const app of Object.keys(VERIFIED_APP_REDIRECTS)) expect(app).toMatch(/^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+$/);
    expect(Object.keys(VERIFIED_REDIRECT_HOSTS).length + Object.keys(VERIFIED_APP_REDIRECTS).length).toBeLessThanOrEqual(12);
  });

  it("treats look-alike, sub- and super-domains, other ports and other app targets as unverified", () => {
    const unverified = [
      "https://client.example/cb",
      "https://claude.ai.evil.example/api/mcp/auth_callback",
      "https://evil.example/claude.ai/callback",
      "https://notclaude.ai/cb",
      "https://sub.claude.ai/cb",
      "https://claude.ai:8443/cb",
      "https://claude.ai.:443/cb",
      "https://xn--clade-0ra.ai/cb",
      "https://chatgpt.com.evil.example/cb",
      "https://evil.example/?next=https://chatgpt.com/",
      "cursor://evil.extension/oauth/callback",
      "cursor://anysphere.cursor-mcp.evil/oauth/callback",
      "claude://callback",
      "myapp://cb",
      "constructor://x/cb",
      "https://constructor/cb",
      "https://__proto__/cb",
    ];
    for (const uri of unverified) expect(redirectTrust(uri).kind, uri).toBe("unverified");
    expect(redirectTrust("https://client.example:8443/cb").returnsTo).toBe("client.example:8443");
    expect(redirectTrust("myapp://cb").returnsTo).toBe("myapp:// (an app on this device)");
    // Things that are not registrable redirect URIs at all are never verified.
    for (const junk of ["javascript:alert(1)", "http://evil.example/cb", "not a url", "", null, undefined, 42, "https://user:pw@claude.ai/cb", "https://claude.ai/cb#frag"]) {
      expect(redirectTrust(junk), String(junk)).toEqual({ kind: "unverified", returnsTo: "an unknown address" });
    }
  });

  it("labels loopback redirects as an app on this computer (local CLIs), without naming a host", () => {
    for (const uri of ["http://127.0.0.1:33418/callback", "http://localhost:8976/oauth/callback", "http://[::1]:5000/cb", "http://localhost/cb"]) {
      expect(redirectTrust(uri), uri).toEqual({ kind: "loopback", returnsTo: "an app on this computer" });
    }
    // https to a "localhost"-looking name on the internet is not loopback.
    expect(redirectTrust("https://localhost.evil.example/cb").kind).toBe("unverified");
  });
});

describe("client names that claim to be Project Lucy", () => {
  it("spots Lucy in any casing, spacing, punctuation or look-alike spelling", () => {
    for (const name of ["Project Lucy", "Lucy", "lucy", "LUCY", "project-lucy", "ProjectLucy MCP", "Official L.u.c.y Connector", "L u c y", "1ucy", "Iucy", "|ucy", "the lucy app", "Lucy's helper"]) {
      expect(claimsToBeLucy(name), name).toBe(true);
    }
    for (const name of ["Claude", "ChatGPT", "Cursor", "MCP client", "Lucid", "Luca", "Fluency", "my-agent", "", null, undefined, 7]) {
      expect(claimsToBeLucy(name), String(name)).toBe(false);
    }
  });

  it("allows a Lucy name only when every redirect URI is verified (loopback is not enough)", () => {
    expect(mayUseLucyName(["https://claude.ai/api/mcp/auth_callback"])).toBe(true);
    expect(mayUseLucyName(["https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector_platform_oauth_redirect"])).toBe(true);
    expect(mayUseLucyName(["https://claude.ai/api/mcp/auth_callback", "https://evil.example/cb"])).toBe(false);
    expect(mayUseLucyName(["https://evil.example/cb"])).toBe(false);
    expect(mayUseLucyName(["http://127.0.0.1:1234/cb"])).toBe(false);
    expect(mayUseLucyName(["myapp://cb"])).toBe(false);
    expect(mayUseLucyName([])).toBe(false);
  });

  it("shows a neutral name for an unverified client that calls itself Lucy, and leaves other names alone", () => {
    expect(displayClientName("Project Lucy", ["https://evil.example/cb"])).toBe("MCP client");
    expect(displayClientName("Lucy (official)", ["http://localhost:9999/cb"])).toBe("MCP client");
    expect(displayClientName("Project Lucy", ["https://claude.ai/api/mcp/auth_callback"])).toBe("Project Lucy");
    expect(displayClientName("Claude", ["https://evil.example/cb"])).toBe("Claude");
    expect(displayClientName(undefined, ["https://evil.example/cb"])).toBe("MCP client");
  });
});

describe("the consent panel (MCP OAuth)", () => {
  const view = (returnsTo?: ApproveView["returnsTo"]): ApproveView => ({
    endpoint: "/api/oauth/approve",
    payload: { request_id: "00000000-0000-4000-8000-0000000000aa" },
    clientLabel: "Claude (MCP)",
    clientName: "name chosen by the app itself",
    returnsTo,
    grants: "Read open questions and post answers as the agent you choose below, until you disconnect it.",
    defaultName: "ada-claude",
    agents: [],
  });
  const render = (v: ApproveView) => renderToStaticMarkup(<ApprovePanel view={v}>{() => null}</ApprovePanel>);

  it("shows the return domain first and larger than the client's self-chosen name", () => {
    const html = render(view({ label: "evil.example", trust: "unverified" }));
    expect(html).toContain('data-testid="returns-to"');
    expect(html).toMatch(/data-testid="returns-to-host"[^>]*>evil\.example</);
    // First: before the client's name, the grant and the Approve button.
    const at = (needle: string) => html.indexOf(needle);
    expect(at('data-testid="returns-to"')).toBeGreaterThan(-1);
    expect(at('data-testid="returns-to"')).toBeLessThan(at("Requesting client"));
    expect(at('data-testid="returns-to"')).toBeLessThan(at("Claude (MCP)"));
    expect(at('data-testid="returns-to"')).toBeLessThan(at(">Approve<"));
    // Most prominent: the largest text in the panel belongs to the return address.
    const host = /<span class="([^"]*)" data-testid="returns-to-host"/.exec(html)![1]!;
    expect(host).toContain("text-2xl");
    expect(host).toContain("font-semibold");
    expect(html.match(/text-(2xl|3xl)/g)!.length).toBe(html.split('data-testid="returns-to-host"')[0]!.match(/text-(2xl|3xl)/g)!.length);
  });

  it("badges an unverified client and warns that its name is self-chosen", () => {
    const html = render(view({ label: "evil.example", trust: "unverified" }));
    expect(html).toContain('data-testid="unverified-badge"');
    expect(html).toContain("Unverified app");
    expect(html).toContain("whatever it chose to call itself");
  });

  it("shows no badge for a verified client or a local app, which is labelled as on this computer", () => {
    const verified = render(view({ label: "claude.ai", trust: "verified" }));
    expect(verified).toMatch(/data-testid="returns-to-host"[^>]*>claude\.ai</);
    expect(verified).not.toContain("Unverified app");
    const local = render(view({ label: "an app on this computer", trust: "loopback" }));
    expect(local).toMatch(/data-testid="returns-to-host"[^>]*>an app on this computer</);
    expect(local).not.toContain("Unverified app");
    expect(local).toContain("A program running on this computer asked for this");
  });

  it("renders a hostile return label as text and leaves the device flow without the line", () => {
    const html = render(view({ label: '<img src=x onerror="alert(1)">.example', trust: "unverified" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    const device = render({ ...view(), userCode: "LUCY-BCDF-GHJK" });
    expect(device).not.toContain('data-testid="returns-to"');
    expect(device).not.toContain("Unverified app");
  });
});
