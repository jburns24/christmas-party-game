import { assertNever, QUESTION_CATEGORIES } from "./types.js";
import type { Question, QuestionCategory, QuestionType } from "./types.js";

const CATEGORY_SET: ReadonlySet<string> = new Set(QUESTION_CATEGORIES);

export function isQuestionCategory(value: unknown): value is QuestionCategory {
  return typeof value === "string" && CATEGORY_SET.has(value);
}

export function getCategoryLabel(category: QuestionCategory): string {
  switch (category) {
    case "who_said":
      return "Who Said It?";
    case "most_likely_to":
      return "Most Likely To";
    case "finish_the_quote":
      return "Finish the Quote";
    case "who_did_it":
      return "Who Did It?";
    case "lore":
      return "Deep Lore";
    case "story":
      return "Story Time";
    case "trivia":
      return "Trivia";
    default:
      return assertNever(category);
  }
}

/**
 * Returns true when the entire prompt is a bare double-quoted line
 * (e.g. `"I love gambling, it's my safe space"`), implying "Who said this?".
 */
export function isBareQuote(prompt: string): boolean {
  const trimmed = prompt.trim();
  return /^["\u201C][^"\u201C\u201D]+["\u201D][.!?]?$/.test(trimmed);
}

/**
 * Deterministically infer a question's category from its type and prompt
 * when no explicit `category` field is set in the question JSON.
 */
export function inferQuestionCategory(type: QuestionType, prompt: string): QuestionCategory {
  const p = prompt.trim();

  if (type === "vote" || /^most\s+likely\s+to\b/i.test(p)) {
    return "most_likely_to";
  }

  // Bare quotes (without a fill-in-the-blank) or explicit "Who [adv] said ..." (including after any "Label:" prefix)
  if (
    (isBareQuote(p) && !/_{3,}/.test(p)) ||
    /^(?:[^:\n]{1,60}:\s*)?who\s+(?:(?:famously|infamously|once|actually|really|allegedly|ever)\s+)?said\b/i.test(
      p,
    ) ||
    /^(?:[^:\n]{1,60}:\s*)?who\s+(?:dropped|uttered)\s+(?:the\s+)?(?:quote|line)\b/i.test(p)
  ) {
    return "who_said";
  }

  // "Finish Joshua's story: ..." (quote/catchphrase words exempt so quote completions stay finish_the_quote)
  if (/^finish\b(?![^:]*\b(?:quote|catchphrase|line|saying)\b)[^:]*\bstory\b/i.test(p)) {
    return "story";
  }

  // Fill-in-the-blank quotes and catchphrases
  if (
    /_{3,}/.test(p) ||
    /^finish\b[^:]*\b(?:quote|catchphrase|line|saying)\b/i.test(p) ||
    /\bcatchphrase\b/i.test(p)
  ) {
    return "finish_the_quote";
  }

  // Other stories and multi-message threads (e.g. "In the <date> lunch thread ...")
  if (
    /\bstory\s*:/i.test(p) ||
    /^in\s+the\b.+\bthread\b/i.test(p) ||
    /^(?:remember\s+when|back\s+in\s+\d{4}|during\s+the\b)/i.test(p)
  ) {
    return "story";
  }

  // Lore and office events (e.g. "Jorsh Borns lore: ...", "Office Presidential Election ...: who was elected")
  if (/\blore\b/i.test(p) || /^office\s+[^:]*:/i.test(p)) {
    return "lore";
  }

  // Other "Who <verb> ...", "Who's / Who'd ...", 'Who "..."', "Whose ...", or "<Label>: who ..."
  if (
    /^who(?:'|\u2019)(?:s|d|ll|ve|re)\b/i.test(p) ||
    /^who\s+(?:\w+|["'\u201C\u2018])/i.test(p) ||
    /^whose\b/i.test(p) ||
    /:\s*who(?:se|(?:'|\u2019)(?:s|d|ll|ve|re))?\b/i.test(p)
  ) {
    return "who_did_it";
  }

  return "trivia";
}

export function resolveQuestionCategory(
  question: Pick<Question, "type" | "prompt" | "category">,
): QuestionCategory {
  if (question.category && isQuestionCategory(question.category)) {
    return question.category;
  }
  return inferQuestionCategory(question.type, question.prompt);
}

const LEADING_MOST_LIKELY_TO_RE = /^most\s+likely\s+to\b[\s:,-]*/i;

export function stripLeadingMostLikelyTo(prompt: string): {
  stripped: boolean;
  remainder: string;
} {
  const trimmed = prompt.trim();
  if (!LEADING_MOST_LIKELY_TO_RE.test(trimmed)) {
    return { stripped: false, remainder: trimmed };
  }
  const remainder = trimmed.replace(LEADING_MOST_LIKELY_TO_RE, "").trim();
  if (remainder.length === 0) {
    return { stripped: false, remainder: trimmed };
  }
  return { stripped: true, remainder };
}

/** Deterministic FNV-1a 32-bit hash (runtime-agnostic for Node & browser). */
function hashQuestionId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function pickVariant(questionId: string, variants: readonly string[]): string {
  const idx = hashQuestionId(questionId) % variants.length;
  return variants[idx]!;
}

const WHO_SAID_BARE_QUOTE_INTROS = [
  "Who said it? Listen closely...",
  "Alright folks, who said this gem?",
  "Time for Who Said It! Here's the quote...",
  "Now tell me, who actually said this?",
] as const;

const WHO_SAID_PROMPT_INTROS = [
  "Quote time, folks!",
  "Here's a classic quote for ya.",
  "Alright, put on your detective hats for this quote.",
  "Let's see who remembers this line.",
] as const;

const MOST_LIKELY_TO_LEAD_INTROS = [
  "Time to vote! Who's most likely to",
  "Cast your votes, folks! Who's most likely to",
  "Crowd favorite round! Who's most likely to",
  "Alright everybody, point your fingers — who's most likely to",
] as const;

const MOST_LIKELY_TO_GENERIC_INTROS = [
  "Time to vote, folks!",
  "Cast your votes on this one!",
  "Crowd favorite round!",
] as const;

const FINISH_THE_QUOTE_INTROS = [
  "Finish the quote, folks!",
  "Fill in the blank on this classic!",
  "Let's see who knows how this one ends.",
  "Alright, complete this unforgettable line!",
] as const;

const WHO_DID_IT_INTROS = [
  "Mystery time! Who did it?",
  "Alright detectives, who's behind this one?",
  "Let's see who's guilty on this one!",
  "Time to point some fingers, folks.",
] as const;

const LORE_INTROS = [
  "Dig deep into the archives for this one!",
  "Time for a little deep lore, folks.",
  "Only the true historians will remember this one.",
  "Dust off the history books for this lore question!",
] as const;

const STORY_INTROS = [
  "Gather 'round, it's story time!",
  "Pull up a chair for this tale, folks.",
  "Oh, I love this story. Listen up!",
  "Let's take a trip down memory lane.",
] as const;

const TRIVIA_INTROS = [
  "Alright folks, holiday trivia time!",
  "Here's a fun trivia one for ya!",
  "Let's test those noggins with some trivia!",
  "Next up, a little trivia!",
] as const;

export interface SpokenIntroResolution {
  category: QuestionCategory;
  intro: string;
  body: string;
}

export function resolveSpokenQuestionParts(
  question: Pick<Question, "id" | "type" | "prompt" | "category" | "intro">,
): SpokenIntroResolution {
  const category = resolveQuestionCategory(question);
  const trimmedPrompt = question.prompt.trim();
  const customIntro = question.intro?.trim();

  if (customIntro && customIntro.length > 0) {
    // Avoid repeating "most likely to" if a custom intro already ends with it
    if (category === "most_likely_to" && /\bmost\s+likely\s+to\s*$/i.test(customIntro)) {
      const { remainder } = stripLeadingMostLikelyTo(trimmedPrompt);
      return { category, intro: customIntro, body: remainder };
    }
    return { category, intro: customIntro, body: trimmedPrompt };
  }

  switch (category) {
    case "who_said": {
      const variants = isBareQuote(trimmedPrompt)
        ? WHO_SAID_BARE_QUOTE_INTROS
        : WHO_SAID_PROMPT_INTROS;
      return {
        category,
        intro: pickVariant(question.id, variants),
        body: trimmedPrompt,
      };
    }
    case "most_likely_to": {
      const { stripped, remainder } = stripLeadingMostLikelyTo(trimmedPrompt);
      if (stripped) {
        return {
          category,
          intro: pickVariant(question.id, MOST_LIKELY_TO_LEAD_INTROS),
          body: remainder,
        };
      }
      return {
        category,
        intro: pickVariant(question.id, MOST_LIKELY_TO_GENERIC_INTROS),
        body: trimmedPrompt,
      };
    }
    case "finish_the_quote":
      return {
        category,
        intro: pickVariant(question.id, FINISH_THE_QUOTE_INTROS),
        body: trimmedPrompt,
      };
    case "who_did_it":
      return {
        category,
        intro: pickVariant(question.id, WHO_DID_IT_INTROS),
        body: trimmedPrompt,
      };
    case "lore":
      return {
        category,
        intro: pickVariant(question.id, LORE_INTROS),
        body: trimmedPrompt,
      };
    case "story":
      return {
        category,
        intro: pickVariant(question.id, STORY_INTROS),
        body: trimmedPrompt,
      };
    case "trivia":
      return {
        category,
        intro: pickVariant(question.id, TRIVIA_INTROS),
        body: trimmedPrompt,
      };
    default:
      return assertNever(category);
  }
}

/**
 * Compose the full spoken text (`<intro> <prompt>`) for a question, without audio tags.
 * Deterministic per `question.id` so ElevenLabs TTS caching and browser speech fallback match.
 */
export function composeSpokenQuestionText(
  question: Pick<Question, "id" | "type" | "prompt" | "category" | "intro">,
): string {
  const { intro, body } = resolveSpokenQuestionParts(question);
  if (!intro) return body;
  if (!body) return intro;
  return `${intro} ${body}`;
}
