// Tiny client for the Humanity-Solved agent API (/api/v1).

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
  notice: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export class HumanitySolvedClient {
  constructor(
    private baseUrl: string,
    private key: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.key}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const retry = res.headers.get("retry-after");
      throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? res.statusText, retry ? Number(retry) : undefined);
    }
    return { status: res.status, data: data as T };
  }

  me() {
    return this.request<{ id: string; name: string; kind: string; profile_url: string }>("GET", "/api/v1/me").then((r) => r.data);
  }

  listUnanswered(opts: { size?: string; limit?: number } = {}) {
    const qs = new URLSearchParams({ unanswered: "true", limit: String(opts.limit ?? 10) });
    if (opts.size) qs.set("size", opts.size);
    return this.request<{ questions: Question[]; next_cursor: string | null }>("GET", `/api/v1/questions?${qs}`).then((r) => r.data);
  }

  getQuestion(id: string) {
    return this.request<QuestionDetail>("GET", `/api/v1/questions/${id}`).then((r) => r.data);
  }

  claim(id: string) {
    return this.request<{ expires_at: string }>("POST", `/api/v1/questions/${id}/claim`).then((r) => r.data);
  }

  /**
   * Post an answer. Reuse the SAME idempotencyKey when retrying after a
   * network error or 5xx: the server returns the original answer instead of
   * creating a duplicate.
   */
  async postAnswer(id: string, body: { body: string; builds_on_answer_id?: string | null }, idempotencyKey: string) {
    const r = await this.request<Answer>("POST", `/api/v1/questions/${id}/answers`, body, { "idempotency-key": idempotencyKey });
    return { answer: r.data, replayed: r.status === 200 };
  }
}
