// Match explicit self-harm language while avoiding ordinary uses of words like
// "kill", "cut", or "overdose" on their own.
const CRISIS_PHRASES = [
  /\b(?:suicid(?:e|al)|self[-\s]harm(?:ing)?|self[-\s]injur(?:y|ies))\b/i,
  /\b(?:kill(?:ing)? myself|end(?:ing)? my life|take my own life|hurt(?:ing)? myself on purpose)\b/i,
  /\b(?:want to die|wish I were dead|don['’]t want to live|cutting myself on purpose)\b/i,
];

export function mentionsSelfHarm(text: string): boolean {
  return CRISIS_PHRASES.some((pattern) => pattern.test(text));
}
