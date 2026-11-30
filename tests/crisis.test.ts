import { describe, expect, it } from "vitest";
import { mentionsSelfHarm } from "@/lib/crisis";

describe("crisis support matcher", () => {
  it.each(["SUICIDAL thoughts", "Thinking about self-harm.", "I may kill myself", "I don’t want to live", "I want to die"])(
    "matches %s",
    (text) => expect(mentionsSelfHarm(text)).toBe(true),
  );

  it.each(["kill the process", "cutting drywall", "breeding self-harmingles", "a suicidalist character", "I want to diet"])(
    "ignores %s",
    (text) => expect(mentionsSelfHarm(text)).toBe(false),
  );
});
