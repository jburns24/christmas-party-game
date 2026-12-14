import { describe, expect, it } from "vitest";
import { computeCountdownState, getUrgentThresholdSeconds } from "../src/shared/timer.js";

describe("getUrgentThresholdSeconds", () => {
  it("returns 5s for timers longer than 5 seconds", () => {
    expect(getUrgentThresholdSeconds(6)).toBe(5);
    expect(getUrgentThresholdSeconds(10)).toBe(5);
    expect(getUrgentThresholdSeconds(15)).toBe(5);
    expect(getUrgentThresholdSeconds(30)).toBe(5);
  });

  it("uses sensible shorter thresholds for timers of 5 seconds or less", () => {
    expect(getUrgentThresholdSeconds(5)).toBe(3);
    expect(getUrgentThresholdSeconds(4)).toBe(3);
    expect(getUrgentThresholdSeconds(3)).toBe(2);
    expect(getUrgentThresholdSeconds(2)).toBe(1);
    expect(getUrgentThresholdSeconds(1)).toBe(1);
  });

  it("returns 0 when untimed", () => {
    expect(getUrgentThresholdSeconds(0)).toBe(0);
    expect(getUrgentThresholdSeconds(-5)).toBe(0);
  });
});

describe("computeCountdownState", () => {
  it("computes smooth fraction, whole seconds, and urgency for a 10s timer", () => {
    const start = computeCountdownState(10_000, 10);
    expect(start.fraction).toBe(1);
    expect(start.secondsLeft).toBe(10);
    expect(start.isUrgent).toBe(false);

    const mid = computeCountdownState(5_500, 10);
    expect(mid.fraction).toBeCloseTo(0.55);
    expect(mid.secondsLeft).toBe(6);
    expect(mid.isUrgent).toBe(false);

    const urgentStart = computeCountdownState(5_000, 10);
    expect(urgentStart.fraction).toBeCloseTo(0.5);
    expect(urgentStart.secondsLeft).toBe(5);
    expect(urgentStart.isUrgent).toBe(true);

    const expired = computeCountdownState(0, 10);
    expect(expired.fraction).toBe(0);
    expect(expired.secondsLeft).toBe(0);
    expect(expired.isUrgent).toBe(false);
  });

  it("keeps the default 3s timer calm for the first second and urgent for the last 2 seconds", () => {
    const calm = computeCountdownState(2_800, 3);
    expect(calm.secondsLeft).toBe(3);
    expect(calm.isUrgent).toBe(false);

    const urgent = computeCountdownState(1_900, 3);
    expect(urgent.secondsLeft).toBe(2);
    expect(urgent.isUrgent).toBe(true);

    const finalSecond = computeCountdownState(400, 3);
    expect(finalSecond.secondsLeft).toBe(1);
    expect(finalSecond.isUrgent).toBe(true);
  });
});
