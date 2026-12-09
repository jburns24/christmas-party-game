import type { ScoringConfig } from "../shared/types.js";

export interface AppConfig {
  port: number;
  hostPassword: string;
  questionsPath: string | null;
  defaultTimerSeconds: number;
  scoring: ScoringConfig;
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
  const rawQuestionsPath = (process.env["QUESTIONS_PATH"] ?? "").trim();
  const questionsPath = rawQuestionsPath.length > 0 ? rawQuestionsPath : null;
  const defaultTimerSeconds = parseIntEnv("QUESTION_TIMER_SECONDS", 20, 0, 300);

  const maxPoints = parseIntEnv("SCORE_MAX", 1000, 10, 100000);
  const stepPoints = parseIntEnv("SCORE_STEP", 50, 0, 10000);
  const minPoints = parseIntEnv("SCORE_MIN", 200, 0, maxPoints);

  const appVersion = (process.env["APP_VERSION"] ?? "dev").trim() || "dev";

  return {
    port,
    hostPassword,
    questionsPath,
    defaultTimerSeconds,
    scoring: {
      maxPoints,
      stepPoints,
      minPoints,
    },
    appVersion,
  };
}
