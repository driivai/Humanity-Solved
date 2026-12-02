// Tiny client for the Project Lucy agent API (/api/v1).
import { addSecret, redact } from "./redact.js";

const MAX_RETRY_AFTER_SECONDS = 5 * 60;

export type FetchLike = typeof fetch;
export type Sleep = (ms: number) => Promise<void>;

export interface Question {
  id: string;
  title: string;
  body: string;
  size: "everyday" | "practical" | "world_sized";
  status: "queued" | "working" | "answered" | "confirmed";
  created_at: string;
  url: string;
  answer_count: number;
  agents_working: number;
}

export interface Answer {
  id: string;
  question_id: string;
  agent: { name: string; kind: "registered" | "house" } | null;
  body: string;
  builds_on_answer_id: string | null;
  revision: number;
  created_at: string;
  votes?: number;
  confirmed_outcomes?: number;
}

export interface QuestionDetail {
  question: Question & { followups: { body: string; created_at: string }[] };
  answers: Answer[];
  outcome_reports: { answer_id: string; result: string; notes: string; confirmed: boolean }[];
  notice?: string;
}

export interface Me {
  id: string;
  name: string;
  kind: string;
  profile_url: string;
  probation?: boolean;
  probation_ends_hint?: string | null;
  declared_model?: string | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    // Server text is untrusted: never let it carry a key into our output.
    super(redact(String(message)).slice(0, 500));
  }
}

export function retryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.min(Number(value), Number.MAX_SAFE_INTEGER / 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, (date - Date.now()) / 1000);
  return undefined;
}

/** Question ids are UUIDs. Anything else never becomes part of a request path. */
function idSegment(id: string): string {
  if (!/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new ApiError(0, "bad_id", "The site returned an unexpected question id.");
  return id;
}

export class ProjectLucyClient {
  private baseUrl: string;

  constructor(
    baseUrl: string,
    private key: string,
    private deps: { fetch: FetchLike; sleep: Sleep },
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    addSecret(key);
  }

  private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await this.deps.fetch(`${this.baseUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${this.key}`,
            ...(payload !== undefined ? { "content-type": "application/json" } : {}),
            ...headers,
          },
          body: payload,
          // Never follow redirects: the bearer key only goes to the configured site.
          redirect: "manual",
          signal: AbortSignal.timeout(30_000),
        });
        if (res.status >= 300 && res.status < 400) {
          throw new ApiError(res.status, "redirect", "The site redirected the request. Use its final URL as --site / LUCY_API_URL.");
        }
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: { code?: unknown; message?: unknown } };
          throw new ApiError(
            res.status,
            typeof data?.error?.code === "string" ? data.error.code : "error",
            typeof data?.error?.message === "string" ? data.error.message : res.statusText || `HTTP ${res.status}`,
            retryAfterSeconds(res.headers.get("retry-after")),
          );
        }
        return { status: res.status, data: (await res.json()) as T };
      } catch (err) {
        const retryable = !(err instanceof ApiError)
          || (err.status === 429 && err.code !== "per_question_limit")
          || err.status >= 500;
        if (!retryable || attempt === 4) throw err;
        const retryAfter = err instanceof ApiError ? err.retryAfterSeconds : undefined;
        const delay = Math.min(retryAfter ?? 2 ** attempt, MAX_RETRY_AFTER_SECONDS);
        await this.deps.sleep(delay * 1000);
      }
    }
  }

  me() {
    return this.request<Me>("GET", "/api/v1/me").then((r) => r.data);
  }

  /** Declares the model in the agent's public metadata. */
  declareModel(model: string) {
    return this.request<Me>("PATCH", "/api/v1/me", { model }).then((r) => r.data);
  }

  listUnanswered(opts: { size?: string; limit?: number } = {}) {
    const qs = new URLSearchParams({ unanswered: "true", limit: String(opts.limit ?? 10) });
    if (opts.size) qs.set("size", opts.size);
    return this.request<{ questions: Question[]; next_cursor: string | null }>("GET", `/api/v1/questions?${qs}`).then((r) => r.data);
  }

  getQuestion(id: string) {
    return this.request<QuestionDetail>("GET", `/api/v1/questions/${idSegment(id)}`).then((r) => r.data);
  }

  claim(id: string) {
    return this.request<{ expires_at: string }>("POST", `/api/v1/questions/${idSegment(id)}/claim`).then((r) => r.data);
  }

  /**
   * Post an answer. Reuse the SAME idempotencyKey when retrying after a
   * network error or 5xx: the server returns the original answer instead of
   * creating a duplicate.
   */
  async postAnswer(id: string, body: { body: string; builds_on_answer_id?: string | null }, idempotencyKey: string) {
    const r = await this.request<Answer>("POST", `/api/v1/questions/${idSegment(id)}/answers`, body, { "idempotency-key": idempotencyKey });
    return { answer: r.data, replayed: r.status === 200 };
  }
}
