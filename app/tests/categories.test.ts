import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  composeSpokenQuestionText,
  getCategoryLabel,
  inferQuestionCategory,
  isBareQuote,
  isQuestionCategory,
  resolveQuestionCategory,
  resolveSpokenQuestionParts,
  stripLeadingMostLikelyTo,
} from "../src/shared/categories.js";
import { QUESTION_CATEGORIES } from "../src/shared/types.js";
import { parseAndValidateQuestions } from "../src/shared/validation.js";

describe("isBareQuote", () => {
  it("detects straight and curly bare double-quoted prompts", () => {
    expect(isBareQuote('"I love gambling, it\'s my safe space"')).toBe(true);
    expect(isBareQuote("\u201CThis is fine.\u201D")).toBe(true);
    expect(isBareQuote('"Tinsel in production!"?')).toBe(true);
  });

  it("returns false for prompts with surrounding text or multiple separate quotes", () => {
    expect(isBareQuote('Who said "This is fine"?')).toBe(false);
    expect(isBareQuote('"Option A" or "Option B"?')).toBe(false);
    expect(isBareQuote("Most likely to sleep through standup?")).toBe(false);
  });
});

describe("inferQuestionCategory", () => {
  it("classifies vote questions and Most likely to prompts as most_likely_to", () => {
    expect(inferQuestionCategory("vote", "Most likely to forget their badge?")).toBe(
      "most_likely_to",
    );
    expect(inferQuestionCategory("vote", "Who brings the best cookies?")).toBe("most_likely_to");
    expect(inferQuestionCategory("choice", "Most likely to reply-all?")).toBe("most_likely_to");
  });

  it("classifies bare quotes and Who said prompts (including labeled prefixes) as who_said", () => {
    expect(inferQuestionCategory("choice", '"I love gambling, it\'s my safe space"')).toBe(
      "who_said",
    );
    expect(inferQuestionCategory("choice", 'Who said "I deployed on Friday"?')).toBe("who_said");
    expect(
      inferQuestionCategory(
        "choice",
        "Who famously said in the workshop chat: 'I accidentally deployed tinsel straight to production'?",
      ),
    ).toBe("who_said");
    expect(inferQuestionCategory("choice", 'Holiday edition: who said "Merry Toyotathon"?')).toBe(
      "who_said",
    );
    expect(inferQuestionCategory("choice", 'Round 2: who said "Ship it on Christmas Eve"?')).toBe(
      "who_said",
    );
    expect(
      inferQuestionCategory("choice", 'Office holiday party: who said "This eggnog is spicy"?'),
    ).toBe("who_said");
    expect(inferQuestionCategory("choice", "Who said the catchphrase?")).toBe("who_said");
  });

  it("classifies fill-in-the-blank quotes and catchphrases as finish_the_quote", () => {
    expect(
      inferQuestionCategory("choice", 'Finish Elf A\'s quote: "Never trust a ____ before noon"'),
    ).toBe("finish_the_quote");
    expect(
      inferQuestionCategory(
        "choice",
        'Frosty\'s Tuesday catchphrase: "It\'s Tuesday, find yourself a ____"',
      ),
    ).toBe("finish_the_quote");
    expect(inferQuestionCategory("choice", "Finish Santa's classic line: Ho, ho, ...")).toBe(
      "finish_the_quote",
    );
    expect(inferQuestionCategory("choice", '"It\'s Tuesday, find yourself a ____"')).toBe(
      "finish_the_quote",
    );
  });

  it("classifies stories and dated threads as story even when containing a blank", () => {
    expect(
      inferQuestionCategory("choice", "Finish Frosty's story: what happened after the sled broke?"),
    ).toBe("story");
    expect(
      inferQuestionCategory(
        "choice",
        'Finish Frosty\'s story: "And then the reindeer ran straight into ____"',
      ),
    ).toBe("story");
    expect(
      inferQuestionCategory(
        "choice",
        "In the Dec 12 lunch thread, what did Snowman C order by mistake?",
      ),
    ).toBe("story");
  });

  it("keeps quote completions as finish_the_quote even when a story or remember-when cue is present", () => {
    expect(
      inferQuestionCategory(
        "choice",
        'Finish Elf A\'s quote from the story hour: "Never trust a ____ before noon"',
      ),
    ).toBe("finish_the_quote");
    expect(
      inferQuestionCategory(
        "choice",
        'Remember when Frosty shouted "I am the ____ of the party"? Finish it.',
      ),
    ).toBe("finish_the_quote");
    expect(
      inferQuestionCategory(
        "choice",
        'Story time: finish Santa\'s catchphrase, "Ho, ho, ____"',
      ),
    ).toBe("finish_the_quote");
  });

  it("classifies lore and office event prompts as lore", () => {
    expect(
      inferQuestionCategory("choice", "North Pole lore: which board game was banned in 2022?"),
    ).toBe("lore");
    expect(
      inferQuestionCategory(
        "choice",
        "Office Presidential Election 2024: who was elected Chief Snack Officer?",
      ),
    ).toBe("lore");
  });

  it("classifies other Who <verb>, Who contractions, Who + quote, Whose, and labeled who prompts as who_did_it", () => {
    expect(inferQuestionCategory("choice", 'Who told Elf A "stop touching the thermostat"?')).toBe(
      "who_did_it",
    );
    expect(inferQuestionCategory("choice", "Who voted for pineapple on the holiday pizza?")).toBe(
      "who_did_it",
    );
    expect(inferQuestionCategory("choice", "Whose phone went off during the all-hands?")).toBe(
      "who_did_it",
    );
    expect(
      inferQuestionCategory("choice", "Holiday edition: who told the reindeer to park in zone B?"),
    ).toBe("who_did_it");
    expect(inferQuestionCategory("choice", "Who's the snack thief?")).toBe("who_did_it");
    expect(inferQuestionCategory("choice", "Who\u2019d bring fruitcake to the swap?")).toBe(
      "who_did_it",
    );
    expect(inferQuestionCategory("choice", 'Who "almost went a day without coffee"?')).toBe(
      "who_did_it",
    );
    expect(inferQuestionCategory("choice", "Round 3: who's behind the glitter prank?")).toBe(
      "who_did_it",
    );
  });

  it("falls back to trivia for general questions", () => {
    expect(
      inferQuestionCategory(
        "choice",
        "Which reindeer's name means 'thunder' in German?",
      ),
    ).toBe("trivia");
    expect(
      inferQuestionCategory(
        "choice",
        "How many ghosts visit Ebenezer Scrooge in A Christmas Carol?",
      ),
    ).toBe("trivia");
  });

  it("categorizes the entire sample question bank cleanly", () => {
    const samplePath = path.resolve(process.cwd(), "questions.sample.json");
    const parsed = parseAndValidateQuestions(fs.readFileSync(samplePath, "utf-8"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const byId = new Map(
      parsed.questions.map((q) => [q.id, resolveQuestionCategory(q)]),
    );
    expect(byId.get("s01")).toBe("who_said");
    expect(byId.get("s02")).toBe("most_likely_to");
    expect(byId.get("s04")).toBe("who_did_it");
    expect(byId.get("s07")).toBe("trivia");
  });
});

describe("resolveQuestionCategory & labels", () => {
  it("honors explicit category overrides over heuristic inference", () => {
    expect(
      resolveQuestionCategory({
        type: "choice",
        prompt: "Which reindeer means thunder?",
        category: "lore",
      }),
    ).toBe("lore");
  });

  it("provides a non-empty display label for every valid category", () => {
    for (const cat of QUESTION_CATEGORIES) {
      expect(isQuestionCategory(cat)).toBe(true);
      expect(getCategoryLabel(cat).length).toBeGreaterThan(0);
    }
    expect(isQuestionCategory("not_a_category")).toBe(false);
  });
});

describe("composeSpokenQuestionText", () => {
  it("is deterministic per question id and rotates across variants", () => {
    const q1 = {
      id: "q-det-1",
      type: "choice" as const,
      prompt: '"Pass the eggnog, please"',
    };
    expect(composeSpokenQuestionText(q1)).toBe(composeSpokenQuestionText(q1));

    const intros = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const parts = resolveSpokenQuestionParts({
        id: `bare-${i}`,
        type: "choice",
        prompt: '"Pass the eggnog, please"',
      });
      intros.add(parts.intro);
    }
    expect(intros.size).toBeGreaterThanOrEqual(3);
  });

  it("announces Who Said It before bare-quote prompts without audio tags", () => {
    const spoken = composeSpokenQuestionText({
      id: "quote-1",
      type: "choice",
      prompt: '"I love gambling, it\'s my safe space"',
    });
    expect(spoken).toMatch(/who\s+.*said/i);
    expect(spoken).toContain('"I love gambling, it\'s my safe space"');
    expect(spoken).not.toMatch(/^\[[^\]]+\]/);
  });

  it("avoids repeating 'Who said' awkwardly when the prompt already starts with 'Who said'", () => {
    const parts = resolveSpokenQuestionParts({
      id: "quote-2",
      type: "choice",
      prompt: 'Who said "I deployed tinsel to production"?',
    });
    expect(parts.category).toBe("who_said");
    expect(parts.intro.toLowerCase()).not.toContain("who said");
    expect(parts.body).toBe('Who said "I deployed tinsel to production"?');
  });

  it("avoids saying 'most likely to' twice for vote prompts", () => {
    const stripped = stripLeadingMostLikelyTo(
      "Most likely to accidentally reply-all to the entire North Pole?",
    );
    expect(stripped.stripped).toBe(true);
    expect(stripped.remainder).toBe(
      "accidentally reply-all to the entire North Pole?",
    );

    const spoken = composeSpokenQuestionText({
      id: "vote-1",
      type: "vote",
      prompt: "Most likely to accidentally reply-all to the entire North Pole?",
    });
    const matches = spoken.toLowerCase().match(/most likely to/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(spoken).toContain("accidentally reply-all to the entire North Pole?");
  });

  it("uses custom intro override when provided and avoids doubling 'most likely to'", () => {
    const customChoice = composeSpokenQuestionText({
      id: "c-1",
      type: "choice",
      prompt: "Which elf built the sleigh?",
      intro: "Special bonus round!",
    });
    expect(customChoice).toBe("Special bonus round! Which elf built the sleigh?");

    const customVote = composeSpokenQuestionText({
      id: "v-1",
      type: "vote",
      prompt: "Most likely to eat all the gingerbread?",
      intro: "Holiday vote! Who's most likely to",
    });
    expect(customVote).toBe("Holiday vote! Who's most likely to eat all the gingerbread?");
  });
});
