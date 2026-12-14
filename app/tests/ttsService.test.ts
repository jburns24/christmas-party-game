import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "../src/server/app.js";
import type { AppConfig } from "../src/server/config.js";
import type { QuestionBank } from "../src/server/questionsLoader.js";
import { RoomManager } from "../src/server/roomManager.js";
import {
  estimateReadingCapMs,
  formatTextForModel,
  supportsAudioTags,
  supportsSimilarityBoost,
  supportsStyleSetting,
  TtsService,
} from "../src/server/ttsService.js";
import { HostAuthService } from "../src/server/wsHandler.js";
import { DEFAULT_SCORING_CONFIG } from "../src/shared/scoring.js";

function parseJsonBody(call: unknown[]): Record<string, unknown> {
  const init = call[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
}

describe("ElevenLabs model capability helpers", () => {
  it("enables audio tags only on eleven_v3, eleven_v4, and eleven_v4_turbo", () => {
    expect(supportsAudioTags("eleven_v4")).toBe(true);
    expect(supportsAudioTags("eleven_v4_turbo")).toBe(true);
    expect(supportsAudioTags("eleven_v3")).toBe(true);

    expect(supportsAudioTags("eleven_turbo_v2_5")).toBe(false);
    expect(supportsAudioTags("eleven_multilingual_v2")).toBe(false);
    expect(supportsAudioTags("eleven_flash_v2_5")).toBe(false);
  });

  it("reports voice setting support accurately per model family", () => {
    expect(supportsStyleSetting("eleven_v4")).toBe(false);
    expect(supportsStyleSetting("eleven_v4_turbo")).toBe(false);
    expect(supportsStyleSetting("eleven_v3")).toBe(false);
    expect(supportsStyleSetting("eleven_turbo_v2_5")).toBe(true);
    expect(supportsStyleSetting("eleven_multilingual_v2")).toBe(true);

    expect(supportsSimilarityBoost("eleven_v4")).toBe(true);
    expect(supportsSimilarityBoost("eleven_v4_turbo")).toBe(true);
    expect(supportsSimilarityBoost("eleven_turbo_v2_5")).toBe(true);
    expect(supportsSimilarityBoost("eleven_v3")).toBe(false);
  });

  it("formats text with tags only on v3/v4 models and avoids double-tagging", () => {
    expect(formatTextForModel("Hello folks!", "eleven_v4", "[warmly, excited]")).toBe(
      "[warmly, excited] Hello folks!",
    );
    expect(formatTextForModel("Hello folks!", "eleven_turbo_v2_5", "[warmly, excited]")).toBe(
      "Hello folks!",
    );
    expect(formatTextForModel("[whispers] Secret story", "eleven_v4", "[warmly, excited]")).toBe(
      "[whispers] Secret story",
    );
    expect(formatTextForModel("Hello folks!", "eleven_v4", "")).toBe("Hello folks!");
  });
});

describe("TtsService", () => {
  it("returns null immediately when ELEVENLABS_API_KEY is unset", async () => {
    const mockFetch = vi.fn();
    const tts = new TtsService({
      apiKey: "",
      voiceId: "voice-1",
      modelId: "eleven_v4",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(tts.isConfigured()).toBe(false);
    expect(await tts.getOrSynthesize("q1", "Hello world")).toBeNull();
    expect(await tts.getOrSynthesizeBackstory("Backstory text")).toBeNull();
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

    // First call hits mocked fetch (older model: no audio tags added!)
    const audio1 = await tts.getOrSynthesize("q1", "Who deployed tinsel?");
    expect(audio1).not.toBeNull();
    expect(audio1!.length).toBe(4);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const body1 = parseJsonBody(mockFetch.mock.calls[0]!);
    expect(body1.text).toBe("Who deployed tinsel?");
    expect(body1.voice_settings).toEqual({ stability: 0.35, similarity_boost: 0.75 });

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

  it("applies v4 audio tags and voice_settings on eleven_v4 without sending unsupported style", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "NOpBlnGInO9m6vDvFkFC",
      modelId: "eleven_v4",
      stability: 0.32,
      similarityBoost: 0.78,
      style: 0.5, // Should be omitted on eleven_v4
      deliveryTags: "[warmly, excited]",
      backstoryTags: "[delighted, warm storytelling] [soft chuckle]",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await tts.getOrSynthesize("q1", "Who ate the last cookie?");
    const promptBody = parseJsonBody(mockFetch.mock.calls[0]!);
    expect(promptBody.model_id).toBe("eleven_v4");
    expect(promptBody.text).toBe("[warmly, excited] Who ate the last cookie?");
    expect(promptBody.voice_settings).toEqual({
      stability: 0.32,
      similarity_boost: 0.78,
    });

    await tts.getOrSynthesizeBackstory("Back in 1998, Uncle Bob hid the cookies.", "q1");
    const backstoryBody = parseJsonBody(mockFetch.mock.calls[1]!);
    expect(backstoryBody.text).toBe(
      "[delighted, warm storytelling] [soft chuckle] Back in 1998, Uncle Bob hid the cookies.",
    );
    expect(backstoryBody.voice_settings).toEqual({
      stability: 0.32,
      similarity_boost: 0.78,
    });
  });

  it("sends style on v2 models when configured > 0 and never prepends tags", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x05]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "v2-voice",
      modelId: "eleven_multilingual_v2",
      stability: 0.4,
      similarityBoost: 0.8,
      style: 0.45,
      deliveryTags: "[warmly, excited]",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await tts.getOrSynthesize("q1", "Classic trivia question");
    const body = parseJsonBody(mockFetch.mock.calls[0]!);
    expect(body.text).toBe("Classic trivia question");
    expect(body.voice_settings).toEqual({
      stability: 0.4,
      similarity_boost: 0.8,
      style: 0.45,
    });
  });

  it("caches backstory audio by text so repeated clicks never re-bill ElevenLabs", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x09]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "NOpBlnGInO9m6vDvFkFC",
      modelId: "eleven_v4",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const first = await tts.getOrSynthesizeBackstory("Elf A pushed to prod on Christmas Eve.", "q1");
    const second = await tts.getOrSynthesizeBackstory("Elf A pushed to prod on Christmas Eve.", "q1");
    const third = await tts.getOrSynthesizeBackstory("  Elf A pushed to prod on Christmas Eve.  ", "q2");

    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(tts.getCachedBackstoryAudio("Elf A pushed to prod on Christmas Eve.")).toEqual(first);
    expect(mockFetch).toHaveBeenCalledTimes(1);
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
    expect(await tts.getOrSynthesizeBackstory("Failing backstory", "q99")).toBeNull();
  });

  it("clamps estimateReadingCapMs between 8s and 45s", () => {
    expect(estimateReadingCapMs("Hi")).toBeGreaterThanOrEqual(8_000);
    expect(estimateReadingCapMs("word ".repeat(200))).toBeLessThanOrEqual(45_000);
  });

  it("uses shorter timeoutMs for live question prompts and longer backstoryTimeoutMs for on-demand backstories", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x08]);
    const slowFetch = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({
              ok: true,
              status: 200,
              arrayBuffer: async () => fakeMp3.buffer,
            });
          }, 60);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "v1",
      modelId: "eleven_v4",
      timeoutMs: 25,
      backstoryTimeoutMs: 150,
      fetchImpl: slowFetch as unknown as typeof fetch,
    });

    // Live question prompt times out at 25ms (< 60ms) so browser speech fallback can run
    expect(await tts.getOrSynthesize("q-slow", "Short question?")).toBeNull();
    // On-demand backstory gets the longer 150ms timeout and succeeds at 60ms
    const backstory = await tts.getOrSynthesizeBackstory("Longer story to tell.", "q-slow");
    expect(backstory).not.toBeNull();
    expect(backstory!.length).toBe(4);
  });
});

describe("Backstory TTS HTTP endpoint", () => {
  const TEST_BANK: QuestionBank = {
    id: "test-bank",
    name: "Test Bank",
    source: "sample",
    questions: [
      {
        id: "q-with-note",
        type: "choice",
        prompt: "Who brought eggnog?",
        choices: ["Elf A", "Reindeer B"],
        answer: "Elf A",
        reveal_note: "Elf A brought a five-gallon jug.",
      },
      {
        id: "q-no-note",
        type: "choice",
        prompt: "Who brought cookies?",
        choices: ["Elf A", "Reindeer B"],
        answer: "Reindeer B",
      },
    ],
  };

  function makeApp(tts: TtsService) {
    const config: AppConfig = {
      port: 3000,
      hostPassword: "",
      joinPassword: "",
      questionsPath: null,
      sampleQuestionId: null,
      defaultTimerSeconds: 3,
      scoring: DEFAULT_SCORING_CONFIG,
      elevenLabsApiKey: tts.isConfigured() ? "test-key" : "",
      elevenLabsVoiceId: "NOpBlnGInO9m6vDvFkFC",
      elevenLabsModelId: "eleven_v4",
      elevenLabsStability: 0.35,
      elevenLabsSimilarityBoost: 0.75,
      elevenLabsStyle: 0,
      elevenLabsDeliveryTags: "[warmly, excited]",
      elevenLabsBackstoryTags: "[delighted, warm storytelling] [soft chuckle]",
      appVersion: "0.2.0",
    };
    const rm = new RoomManager({
      defaultBanks: [TEST_BANK],
      defaultQuestionSource: "sample",
      defaultTimerSeconds: 3,
      scoring: DEFAULT_SCORING_CONFIG,
      ttsService: tts,
    });
    const room = rm.createRoom();
    const app = createHttpApp(
      config,
      rm,
      new HostAuthService(""),
      {
        id: "sample",
        type: "choice",
        prompt: "Sample?",
        choices: ["A", "B"],
      },
      tts,
    );
    return { app, room, rm };
  }

  it("returns 404 when TTS is unconfigured", async () => {
    const tts = new TtsService({ apiKey: "", voiceId: "v", modelId: "eleven_v4" });
    const { app, room, rm } = makeApp(tts);
    const res = await app.request(`/api/rooms/${room.code}/tts/q-with-note/backstory`, {
      headers: { "x-host-token": room.hostToken },
    });
    expect(res.status).toBe(404);
    rm.dispose();
  });

  it("enforces host token, checks backstory presence, and serves cached audio/mpeg", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x07]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));
    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "NOpBlnGInO9m6vDvFkFC",
      modelId: "eleven_v4",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const { app, room, rm } = makeApp(tts);

    // Bad host token -> 401
    const unauth = await app.request(`/api/rooms/${room.code}/tts/q-with-note/backstory`, {
      headers: { "x-host-token": "wrong-token" },
    });
    expect(unauth.status).toBe(401);

    // Question without reveal_note -> 404
    const noNote = await app.request(`/api/rooms/${room.code}/tts/q-no-note/backstory`, {
      headers: { "x-host-token": room.hostToken },
    });
    expect(noNote.status).toBe(404);

    // Valid backstory -> 200 audio/mpeg
    const ok1 = await app.request(`/api/rooms/${room.code}/tts/q-with-note/backstory`, {
      headers: { "x-host-token": room.hostToken },
    });
    expect(ok1.status).toBe(200);
    expect(ok1.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await ok1.arrayBuffer())).toEqual(fakeMp3);

    // Repeated request hits cache without calling ElevenLabs again
    const ok2 = await app.request(`/api/rooms/${room.code}/tts/q-with-note/backstory`, {
      headers: { "x-host-token": room.hostToken },
    });
    expect(ok2.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    rm.dispose();
  });

  it("synthesizes question TTS with v4 audio tags in front of the category intro and shares prefetch cache", async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x0a]);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => fakeMp3.buffer,
    }));
    const tts = new TtsService({
      apiKey: "test-key",
      voiceId: "NOpBlnGInO9m6vDvFkFC",
      modelId: "eleven_v4",
      deliveryTags: "[warmly, excited]",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const { app, room, rm } = makeApp(tts);

    // Start game -> prefetches the first question's spoken intro + prompt
    rm.startGame(room.code);
    await new Promise((r) => setTimeout(r, 20));
    const activeQ = rm.getHostState(room.code).currentQuestion!;
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const prefetchedBody = parseJsonBody(mockFetch.mock.calls[0]!);
    expect(prefetchedBody.text).toBe(`[warmly, excited] ${activeQ.spokenPrompt}`);

    // Live HTTP request hits the exact same cache key (no second ElevenLabs call)
    const liveRes = await app.request(`/api/rooms/${room.code}/tts/${activeQ.id}`, {
      headers: { "x-host-token": room.hostToken },
    });
    expect(liveRes.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    rm.dispose();
  });
});
