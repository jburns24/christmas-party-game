import { isQuestionCategory } from "./categories.js";
import { QUESTION_CATEGORIES } from "./types.js";
import type { Question, QuestionCategory } from "./types.js";

export interface ValidationSuccess {
  ok: true;
  questions: Question[];
}

export interface ValidationFailure {
  ok: false;
  errors: string[];
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

export function parseAndValidateQuestions(rawJson: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid JSON";
    return { ok: false, errors: [`Invalid JSON: ${detail}`] };
  }
  return validateQuestions(parsed);
}

export function validateQuestions(input: unknown): ValidationResult {
  if (!Array.isArray(input)) {
    return { ok: false, errors: ["Question file must be a JSON array of question objects."] };
  }

  if (input.length === 0) {
    return { ok: false, errors: ["Question list must contain at least one question."] };
  }

  const errors: string[] = [];
  const questions: Question[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    const prefix = `Question #${i + 1}`;

    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${prefix}: must be a JSON object.`);
      continue;
    }

    const record = item as Record<string, unknown>;
    const itemErrors: string[] = [];

    // id
    const rawId = record["id"];
    let id = "";
    if (typeof rawId !== "string" || rawId.trim().length === 0) {
      itemErrors.push(`${prefix}: "id" must be a non-empty string.`);
    } else {
      id = rawId.trim();
      if (seenIds.has(id)) {
        itemErrors.push(`${prefix}: duplicate "id" "${id}".`);
      } else {
        seenIds.add(id);
      }
    }

    // type
    const rawType = record["type"];
    if (rawType !== "choice" && rawType !== "vote") {
      itemErrors.push(`${prefix}: "type" must be "choice" or "vote".`);
    }

    // prompt
    const rawPrompt = record["prompt"];
    let prompt = "";
    if (typeof rawPrompt !== "string" || rawPrompt.trim().length === 0) {
      itemErrors.push(`${prefix}: "prompt" must be a non-empty string.`);
    } else {
      prompt = rawPrompt.trim();
    }

    // choices
    const rawChoices = record["choices"];
    const choices: string[] = [];
    if (!Array.isArray(rawChoices)) {
      itemErrors.push(`${prefix}: "choices" must be an array of 2 to 6 strings.`);
    } else {
      if (rawChoices.length < 2 || rawChoices.length > 6) {
        itemErrors.push(`${prefix}: "choices" must contain between 2 and 6 options (got ${rawChoices.length}).`);
      }
      const seenChoices = new Set<string>();
      for (let c = 0; c < rawChoices.length; c++) {
        const rawChoice = rawChoices[c];
        if (typeof rawChoice !== "string" || rawChoice.trim().length === 0) {
          itemErrors.push(`${prefix}: choices[${c}] must be a non-empty string.`);
        } else {
          const trimmed = rawChoice.trim();
          if (seenChoices.has(trimmed)) {
            itemErrors.push(`${prefix}: duplicate choice "${trimmed}".`);
          } else {
            seenChoices.add(trimmed);
            choices.push(trimmed);
          }
        }
      }
    }

    // answer
    const rawAnswer = record["answer"];
    let answer: string | null = null;
    if (rawType === "choice") {
      if (typeof rawAnswer !== "string" || rawAnswer.trim().length === 0) {
        itemErrors.push(`${prefix}: "answer" must be a non-empty string for "choice" questions.`);
      } else {
        answer = rawAnswer.trim();
        if (choices.length > 0 && !choices.includes(answer)) {
          itemErrors.push(
            `${prefix}: "answer" "${answer}" does not match any option in "choices" [${choices.join(", ")}].`,
          );
        }
      }
    } else if (rawType === "vote") {
      if (rawAnswer !== null) {
        itemErrors.push(`${prefix}: "answer" must be null for "vote" questions.`);
      }
      answer = null;
    }

    // reveal_note (optional)
    const rawNote = record["reveal_note"];
    let revealNote: string | undefined;
    if (rawNote !== undefined && rawNote !== null) {
      if (typeof rawNote !== "string") {
        itemErrors.push(`${prefix}: "reveal_note" must be a string when provided.`);
      } else if (rawNote.trim().length > 0) {
        revealNote = rawNote.trim();
      }
    }

    // category (optional)
    const rawCategory = record["category"];
    let category: QuestionCategory | undefined;
    if (rawCategory !== undefined && rawCategory !== null) {
      if (typeof rawCategory !== "string" || !isQuestionCategory(rawCategory.trim())) {
        itemErrors.push(
          `${prefix}: "category" must be one of [${QUESTION_CATEGORIES.join(", ")}] when provided.`,
        );
      } else {
        category = rawCategory.trim() as QuestionCategory;
      }
    }

    // intro (optional)
    const rawIntro = record["intro"];
    let intro: string | undefined;
    if (rawIntro !== undefined && rawIntro !== null) {
      if (typeof rawIntro !== "string") {
        itemErrors.push(`${prefix}: "intro" must be a string when provided.`);
      } else if (rawIntro.trim().length > 0) {
        intro = rawIntro.trim();
      }
    }

    if (itemErrors.length > 0) {
      errors.push(...itemErrors);
    } else if (rawType === "choice" || rawType === "vote") {
      questions.push({
        id,
        type: rawType,
        prompt,
        choices,
        answer,
        ...(revealNote !== undefined ? { reveal_note: revealNote } : {}),
        ...(category !== undefined ? { category } : {}),
        ...(intro !== undefined ? { intro } : {}),
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, questions };
}
