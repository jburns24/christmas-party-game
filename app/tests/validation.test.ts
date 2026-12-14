import { describe, expect, it } from "vitest";
import { parseAndValidateQuestions, validateQuestions } from "../src/shared/validation.js";

describe("validateQuestions", () => {
  it("accepts valid choice and vote questions with up to 6 choices", () => {
    const res = validateQuestions([
      {
        id: "q1",
        type: "choice",
        prompt: "Pick the right elf",
        choices: ["Elf A", "Reindeer B", "Snowman C", "Gingerbread D", "Mrs. Claus", "Frosty"],
        answer: "Elf A",
        reveal_note: "Fun backstory!",
      },
      {
        id: "q2",
        type: "vote",
        prompt: "Most likely to sing karaoke?",
        choices: ["Elf A", "Reindeer B"],
        answer: null,
      },
    ]);

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.questions).toHaveLength(2);
      expect(res.questions[0]?.choices).toHaveLength(6);
      expect(res.questions[0]?.reveal_note).toBe("Fun backstory!");
      expect(res.questions[1]?.answer).toBeNull();
    }
  });

  it("rejects malformed JSON with a clear error", () => {
    const res = parseAndValidateQuestions("{ not valid json");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toMatch(/Invalid JSON/i);
    }
  });

  it("rejects non-array and empty array", () => {
    expect(validateQuestions({}).ok).toBe(false);
    expect(validateQuestions([]).ok).toBe(false);
  });

  it("rejects more than 6 choices or fewer than 2 choices", () => {
    const tooMany = validateQuestions([
      {
        id: "q1",
        type: "choice",
        prompt: "Too many?",
        choices: ["1", "2", "3", "4", "5", "6", "7"],
        answer: "1",
      },
    ]);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.errors.some((e) => e.includes("between 2 and 6"))).toBe(true);
    }

    const tooFew = validateQuestions([
      {
        id: "q2",
        type: "vote",
        prompt: "Too few?",
        choices: ["Only One"],
        answer: null,
      },
    ]);
    expect(tooFew.ok).toBe(false);
  });

  it("rejects duplicate IDs, duplicate choices, and answer mismatches", () => {
    const res = validateQuestions([
      {
        id: "dup",
        type: "choice",
        prompt: "Q1",
        choices: ["A", "A"],
        answer: "NotInList",
      },
      {
        id: "dup",
        type: "vote",
        prompt: "Q2",
        choices: ["X", "Y"],
        answer: "X",
      },
    ]);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("duplicate choice"))).toBe(true);
      expect(res.errors.some((e) => e.includes("does not match"))).toBe(true);
      expect(res.errors.some((e) => e.includes('duplicate "id"'))).toBe(true);
      expect(res.errors.some((e) => e.includes('must be null for "vote"'))).toBe(true);
    }
  });

  it("accepts optional category and intro fields and ignores extra private metadata", () => {
    const res = validateQuestions([
      {
        id: "q1",
        type: "choice",
        prompt: '"Tinsel belongs in production"',
        choices: ["Elf A", "Reindeer B"],
        answer: "Elf A",
        category: "who_said",
        intro: "Gather round, who said this one?",
        subject_person: "Elf A",
        source_url: "https://example.invalid/msg/1",
        notes: "private note",
        old_number: 42,
      },
      {
        id: "q2",
        type: "vote",
        prompt: "Most likely to forget their coat?",
        choices: ["Elf A", "Reindeer B"],
        answer: null,
        category: null,
        intro: "   ",
      },
    ]);

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.questions[0]?.category).toBe("who_said");
      expect(res.questions[0]?.intro).toBe("Gather round, who said this one?");
      expect(res.questions[1]?.category).toBeUndefined();
      expect(res.questions[1]?.intro).toBeUndefined();
    }
  });

  it("rejects invalid category enum values and non-string intro values", () => {
    const res = validateQuestions([
      {
        id: "q1",
        type: "choice",
        prompt: "Pick one",
        choices: ["A", "B"],
        answer: "A",
        category: "made_up_category",
        intro: 123,
      },
    ]);

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes('"category" must be one of'))).toBe(true);
      expect(res.errors.some((e) => e.includes('"intro" must be a string'))).toBe(true);
    }
  });
});
