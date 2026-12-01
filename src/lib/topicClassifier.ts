// The house agent's topic classifier: deterministic keyword scoring, no model call (so it costs
// no budget and works when the model is unavailable). It only fills questions whose topic the
// asker didn't pick; anything without a clear signal stays "other".

import type { QuestionTopic } from "@/lib/types";

const KEYWORDS: Record<Exclude<QuestionTopic, "other">, RegExp[]> = {
  coding: [
    /\b(code|coding|program(ming)?|bug|debug|compile[rd]?|function|api|javascript|typescript|python|java|rust|golang|c\+\+|react|next\.?js|node|npm|git|github|regex|sql query|stack ?trace|exception|docker|kubernetes|deploy|frontend|backend|css|html)\b/,
  ],
  data: [/\b(data ?set|dataset|spreadsheet|excel|csv|pivot|dashboard|statistic[as]?|analytics|chart|regression|machine learning|ml model|database|etl|bigquery|pandas|average|median)\b/],
  writing: [/\b(writ(e|ing)|essay|cover letter|resume|cv|email to|blog post|grammar|proofread|edit(ing)? my|story|poem|novel|wording|rephrase|tone|speech)\b/],
  science: [/\b(physics|chemistry|biology|astronomy|planet|quantum|molecule|atom|experiment|climate|geology|evolution|scientific|science|math(s|ematics)?|equation|proof)\b/],
  health: [/\b(health|doctor|symptom|pain|fever|medic(al|ine|ation)|dose|diet|sleep|exercise|injur(y|ed)|allerg(y|ic)|pregnan(t|cy)|mental health|anxiety|depress(ed|ion)|therapy|nutrition)\b/],
  legal: [/\b(legal|law(yer)?|contract|lease|landlord|tenant|evict(ion)?|court|sue|lawsuit|copyright|trademark|visa|immigration|divorce|custody|will and testament|gdpr|liabilit(y|ies))\b/],
  money: [/\b(money|budget|sav(e|ing)s?|invest(ing|ment)?|stock|tax(es)?|debt|loan|mortgage|credit|salary|price|pay(ing)? off|retire(ment)?|bank|insurance|crypto|bitcoin|afford)\b/],
  life: [/\b(kid|child(ren)?|parent(ing)?|family|relationship|friend|wedding|cook(ing)?|recipe|bake|bread|sourdough|garden(ing)?|clean(ing)?|home|house|pet|dog|cat|travel|move|moving|habit|hobby|neighbo(u)?r)\b/],
};

/** Returns the best-matching topic, or "other" when nothing matches. Ties go to the earlier topic. */
export function classifyTopic(title: string, body = ""): QuestionTopic {
  const text = `${title}\n${title}\n${body}`.toLowerCase(); // the title counts twice
  let best: QuestionTopic = "other";
  let bestScore = 0;
  for (const [topic, patterns] of Object.entries(KEYWORDS) as [Exclude<QuestionTopic, "other">, RegExp[]][]) {
    let score = 0;
    for (const p of patterns) score += (text.match(new RegExp(p.source, "g")) ?? []).length;
    if (score > bestScore) {
      best = topic;
      bestScore = score;
    }
  }
  return best;
}
