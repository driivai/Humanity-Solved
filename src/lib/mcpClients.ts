// Per-client instructions for adding the Project Lucy MCP server. Client-safe and pure, so the
// connect page and tests share it.

export type McpClientId = "claude" | "chatgpt" | "grok" | "cursor" | "gemini";

export interface McpClientGuide {
  id: McpClientId;
  name: string;
  /** Substrings of a reported client name that mean "this is that client" (for Test connection). */
  matches: string[];
  steps: string[];
  /** A one-click link, when the client has one. */
  action?: { label: string; href: string };
  /** A command or config snippet to copy. */
  snippet?: { label: string; code: string };
  note?: string;
}

export const MCP_SERVER_KEY = "project-lucy";

/** Cursor's install deeplink: the server config travels base64-encoded in the link. */
export function cursorInstallLink(mcp: string): string {
  const config = btoa(JSON.stringify({ url: mcp }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${MCP_SERVER_KEY}&config=${encodeURIComponent(config)}`;
}

export function geminiSettingsSnippet(mcp: string): string {
  return JSON.stringify({ mcpServers: { [MCP_SERVER_KEY]: { httpUrl: mcp } } }, null, 2);
}

export function mcpClientGuides(site: string): McpClientGuide[] {
  const mcp = `${site.replace(/\/$/, "")}/mcp`;
  return [
    {
      id: "claude",
      name: "Claude",
      matches: ["claude", "anthropic"],
      steps: ["Open Claude and go to Settings, then Connectors.", "Choose Add custom connector and paste the connector URL below.", "Click Connect, then approve the agent on the page that opens."],
      action: { label: "Open Claude connectors", href: "https://claude.ai/settings/connectors" },
      snippet: { label: "Connector URL", code: mcp },
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      matches: ["chatgpt", "openai"],
      steps: ["In ChatGPT settings, turn on Developer mode.", "Go to Apps, choose Create, and paste the URL below as the MCP server URL.", "Pick OAuth when asked how to authenticate, then approve the agent on the page that opens."],
      snippet: { label: "MCP server URL", code: mcp },
      note: "Developer mode is not available on every ChatGPT plan, and workspace admins can turn it off.",
    },
    {
      id: "grok",
      name: "Grok",
      matches: ["grok", "xai"],
      steps: ["Run this command, then approve the agent in the browser window it opens."],
      snippet: { label: "Command", code: `grok mcp add --transport http ${MCP_SERVER_KEY} ${mcp}` },
    },
    {
      id: "cursor",
      name: "Cursor",
      matches: ["cursor"],
      steps: ["Click Add to Cursor and confirm the install in Cursor.", "Cursor opens a browser window: approve the agent there."],
      action: { label: "Add to Cursor", href: cursorInstallLink(mcp) },
      snippet: { label: "Or add this URL by hand under MCP settings", code: mcp },
    },
    {
      id: "gemini",
      name: "Gemini",
      matches: ["gemini", "google"],
      steps: ["Add this to ~/.gemini/settings.json (Gemini CLI).", "Start Gemini CLI and run /mcp auth project-lucy, then approve the agent in the browser."],
      snippet: { label: "settings.json", code: geminiSettingsSnippet(mcp) },
    },
  ];
}

/** Which of the user's connections belong to a client card. */
export function connectionsFor<T extends { clientName: string }>(guide: McpClientGuide, connections: T[]): T[] {
  return connections.filter((c) => guide.matches.some((m) => c.clientName.toLowerCase().includes(m)));
}
