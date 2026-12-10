import { describe, expect, it, vi } from "vitest";
import { estimateReadingCapMs, TtsService } from "../src/server/ttsService.js";

describe("TtsService", () => {
  it("returns null immediately when ELEVENLABS_API_KEY is unset", async () => {
    const mockFetch = vi.fn();
    const tts = new TtsService({
      apiKey: "",
      voiceId: "voice-1",
      modelId: "model-1",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(tts.isConfigured()).toBe(false);
    expect(await tts.getOrSynthesize("q1", "Hello world")).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("calls ElevenLabs API, caches audio per questionId, and supports prefetch", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "JBFqnCBsd6RMkjVDRZzb",
      modelId: "eleven_turbo_v2_5",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(tts.isConfigured()).toBe(true);

    // First call hits mocked fetch
    const audio1 = await tts.getOrSynthesize("q1", "Who deployed tinsel?");
    expect(audio1).not.toBeNull();
    expect(audio1!.length).toBe(4);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second call uses in-memory cache
    const audio2 = await tts.getOrSynthesize("q1", "Who deployed tinsel?");
    expect(audio2).toEqual(audio1);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Prefetch warms cache for q2
    tts.prefetch("q2", "Next question prompt");
    await new Promise((r) => setTimeout(r, 20));
    expect(tts.getCachedAudio("q2")).toBeDefined();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("returns null gracefully when ElevenLabs returns an error", async () => {
    const mockFetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      arrayBuffer: async () => new ArrayBuffer(0),
    }));

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "v1",
      modelId: "m1",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(await tts.getOrSynthesize("q99", "Failing prompt")).toBeNull();
  });

  it("clamps estimateReadingCapMs between 8s and 45s", () => {
    expect(estimateReadingCapMs("Hi")).toBeGreaterThanOrEqual(8_000);
    expect(estimateReadingCapMs("word ".repeat(200))).toBeLessThanOrEqual(45_000);
  });
});
