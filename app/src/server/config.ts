import type { ScoringConfig } from "../shared/types.js";

export const DEFAULT_ELEVENLABS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"; // ElevenLabs "George" (warm narrator)
export const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_turbo_v2_5";
export const DEFAULT_ELEVENLABS_STABILITY = 0.35;
export const DEFAULT_ELEVENLABS_SIMILARITY_BOOST = 0.75;
export const DEFAULT_ELEVENLABS_STYLE = 0;
export const DEFAULT_ELEVENLABS_DELIVERY_TAGS = "[warmly, excited]";
export const DEFAULT_ELEVENLABS_BACKSTORY_TAGS = "[delighted, warm storytelling] [soft chuckle]";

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
  elevenLabsStability: number;
  elevenLabsSimilarityBoost: number;
  elevenLabsStyle: number;
  elevenLabsDeliveryTags: string;
  elevenLabsBackstoryTags: string;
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

function parseFloatEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid env ${name}="${raw}": expected number between ${min} and ${max}.`);
  }
  return parsed;
}

function parseTagEnv(name: string, fallback: string): string {
  const raw = process.env[name];
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "none") {
    return "";
  }
  return trimmed;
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
  const elevenLabsStability = parseFloatEnv(
    "ELEVENLABS_STABILITY",
    DEFAULT_ELEVENLABS_STABILITY,
    0,
    1,
  );
  const elevenLabsSimilarityBoost = parseFloatEnv(
    "ELEVENLABS_SIMILARITY_BOOST",
    DEFAULT_ELEVENLABS_SIMILARITY_BOOST,
    0,
    1,
  );
  const elevenLabsStyle = parseFloatEnv("ELEVENLABS_STYLE", DEFAULT_ELEVENLABS_STYLE, 0, 1);
  const elevenLabsDeliveryTags = parseTagEnv(
    "ELEVENLABS_DELIVERY_TAGS",
    DEFAULT_ELEVENLABS_DELIVERY_TAGS,
  );
  const elevenLabsBackstoryTags = parseTagEnv(
    "ELEVENLABS_BACKSTORY_TAGS",
    DEFAULT_ELEVENLABS_BACKSTORY_TAGS,
  );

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
    elevenLabsStability,
    elevenLabsSimilarityBoost,
    elevenLabsStyle,
    elevenLabsDeliveryTags,
    elevenLabsBackstoryTags,
    appVersion,
  };
}
