/**
 * Determine how many final seconds trigger the urgent "low-health" pulse and per-second beep.
 *
 * - For timers longer than 5s (e.g. 10s, 15s, 30s): urgent for the final 5 seconds.
 * - For 4–5s timers: urgent for the final 3 seconds (so the bar starts calm before pulsing).
 * - For 3s timers (the default): urgent for the final 2 seconds.
 * - For 1–2s timers: urgent for the final 1 second.
 * - For 0s (untimed): never urgent (0).
 */
export function getUrgentThresholdSeconds(timerSeconds: number): number {
  if (timerSeconds <= 0) return 0;
  if (timerSeconds > 5) return 5;
  if (timerSeconds >= 4) return 3;
  if (timerSeconds === 3) return 2;
  return 1;
}

export interface CountdownState {
  /** Fraction of time remaining, clamped to [0, 1]. */
  fraction: number;
  /** Whole seconds left (rounded up, 0 when expired). */
  secondsLeft: number;
  /** Threshold in seconds below which the urgent pulse + beep activates. */
  urgentThresholdSeconds: number;
  /** True while actively inside the final urgent window (and > 0ms left). */
  isUrgent: boolean;
}

export function computeCountdownState(remainingMs: number, timerSeconds: number): CountdownState {
  const totalMs = Math.max(0, timerSeconds * 1000);
  const clampedMs = Math.max(0, remainingMs);
  const fraction = totalMs > 0 ? Math.max(0, Math.min(1, clampedMs / totalMs)) : 0;
  const secondsLeft = Math.max(0, Math.ceil(clampedMs / 1000));
  const urgentThresholdSeconds = getUrgentThresholdSeconds(timerSeconds);
  const isUrgent =
    urgentThresholdSeconds > 0 && clampedMs > 0 && clampedMs <= urgentThresholdSeconds * 1000;

  return {
    fraction,
    secondsLeft,
    urgentThresholdSeconds,
    isUrgent,
  };
}
