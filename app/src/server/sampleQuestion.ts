import type { SampleQuestionPreview } from "../shared/types.js";
import type { QuestionBank } from "./questionsLoader.js";

export const BUILTIN_SAMPLE_QUESTION: SampleQuestionPreview = {
  id: "__builtin_sample__",
  type: "choice",
  prompt: "Which of Santa's reindeer is famous for guiding the sleigh with a glowing red nose?",
  choices: ["Dasher", "Dancer", "Prancer", "Vixen", "Rudolph", "Blitzen"],
};

export interface ResolvedSampleQuestion {
  preview: SampleQuestionPreview;
  excludedQuestionId: string | null;
}

/**
 * Resolve the sample question shown on the home/join page.
 * If SAMPLE_QUESTION_ID matches a question in the loaded banks, expose only its prompt
 * and choices (never the answer) and exclude its ID from play.
 * Otherwise return the built-in fake Christmas sample.
 */
export function resolveSampleQuestion(
  banks: readonly QuestionBank[],
  sampleQuestionId: string | null,
): ResolvedSampleQuestion {
  if (!sampleQuestionId) {
    return { preview: BUILTIN_SAMPLE_QUESTION, excludedQuestionId: null };
  }

  for (const bank of banks) {
    const match = bank.questions.find((q) => q.id === sampleQuestionId);
    if (match) {
      return {
        preview: {
          id: match.id,
          type: match.type,
          prompt: match.prompt,
          choices: [...match.choices],
        },
        excludedQuestionId: match.id,
      };
    }
  }

  console.warn(
    `[startup] SAMPLE_QUESTION_ID="${sampleQuestionId}" was not found in loaded banks; falling back to built-in sample question.`,
  );
  return { preview: BUILTIN_SAMPLE_QUESTION, excludedQuestionId: null };
}
