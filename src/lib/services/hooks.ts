import "server-only";

// Side effects that run after the source-of-truth write succeeded.
// Each one must swallow its own errors: they never affect the user's request.

export async function onQuestionCreated(questionId: string): Promise<void> {
  void questionId;
}

export async function onAnswerCreated(answerId: string): Promise<void> {
  void answerId;
}

export async function onQuestionConfirmed(questionId: string): Promise<void> {
  void questionId;
}
