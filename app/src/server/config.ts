import type { ScoringConfig } from "../shared/types.js";

export const DEFAULT_ELEVENLABS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"; // ElevenLabs "George" (warm narrator)
export const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_turbo_v2_5";

export interface AppConfig {
  port: number;
  hostPassword: string;
  joinPassword: string;
  questionsPath: string | null;
  sampleQuestionId: string | null;
  defaultTimerSeconds: number;
  scoring: ScoringConfig;
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  appVersion: string;
}

function parseIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid env ${name}="${raw}": expected integer between ${min} and ${max}.`);
  }
  return parsed;
}

export function loadConfig(): AppConfig {
  const port = parseIntEnv("PORT", 3000, 1, 65535);
  const hostPassword = (process.env["HOST_PASSWORD"] ?? "").trim();
  const joinPassword = (process.env["JOIN_PASSWORD"] ?? "").trim();
  const rawQuestionsPath = (process.env["QUESTIONS_PATH"] ?? "").trim();
  const questionsPath = rawQuestionsPath.length > 0 ? rawQuestionsPath : null;
  const rawSampleId = (process.env["SAMPLE_QUESTION_ID"] ?? "").trim();
  const sampleQuestionId = rawSampleId.length > 0 ? rawSampleId : null;
  const defaultTimerSeconds = parseIntEnv("QUESTION_TIMER_SECONDS", 3, 0, 300);

  const maxPoints = parseIntEnv("SCORE_MAX", 1000, 10, 100000);
  const stepPoints = parseIntEnv("SCORE_STEP", 50, 0, 10000);
  const minPoints = parseIntEnv("SCORE_MIN", 200, 0, maxPoints);

  const elevenLabsApiKey = (process.env["ELEVENLABS_API_KEY"] ?? "").trim();
  const elevenLabsVoiceId =
    (process.env["ELEVENLABS_VOICE_ID"] ?? "").trim() || DEFAULT_ELEVENLABS_VOICE_ID;
  const elevenLabsModelId =
    (process.env["ELEVENLABS_MODEL_ID"] ?? "").trim() || DEFAULT_ELEVENLABS_MODEL_ID;

  const appVersion = (process.env["APP_VERSION"] ?? "dev").trim() || "dev";

  return {
    port,
    hostPassword,
    joinPassword,
    questionsPath,
    sampleQuestionId,
    defaultTimerSeconds,
    scoring: {
      maxPoints,
      stepPoints,
      minPoints,
    },
    elevenLabsApiKey,
    elevenLabsVoiceId,
    elevenLabsModelId,
    appVersion,
  };
}
