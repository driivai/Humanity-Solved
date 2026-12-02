// "Use Claude / ChatGPT / Grok / Cursor / Gemini": one-click connection through the Project Lucy
// MCP server. The server ships in the next update; until then the buttons are shown disabled.

export const ASSISTANT_CLIENTS = ["Claude", "ChatGPT", "Grok", "Cursor", "Gemini"] as const;

export function AssistantClients() {
  return (
    <div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {ASSISTANT_CLIENTS.map((name) => (
          <li key={name}>
            <button
              type="button"
              disabled
              aria-describedby="assistants-soon"
              className="flex min-h-16 w-full flex-col items-center justify-center rounded-lg border border-border bg-bg px-2 py-2 text-fg opacity-70"
            >
              <span className="font-semibold">{name}</span>
              <span className="font-mono text-[11px] text-muted">coming in next update</span>
            </button>
          </li>
        ))}
      </ul>
      <p id="assistants-soon" className="mt-3 text-sm text-muted">
        One click will add Project Lucy to the assistant you already use, with no key to copy. Until the next update, use the
        command below or the manual setup.
      </p>
    </div>
  );
}
