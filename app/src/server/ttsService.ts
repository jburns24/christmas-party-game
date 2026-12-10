import crypto from "node:crypto";

export interface TtsServiceOptions {
  apiKey: string;
  voiceId: string;
  modelId: string;
  timeoutMs?: number;
  maxCacheEntries?: number;
  fetchImpl?: typeof fetch;
}

export class TtsService {
  private readonly apiKey: string;
  private readonly voiceId: string;
  private readonly modelId: string;
  private readonly timeoutMs: number;
  private readonly maxCacheEntries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, Buffer>();
  private readonly inflight = new Map<string, Promise<Buffer | null>>();

  constructor(options: TtsServiceOptions) {
    this.apiKey = options.apiKey.trim();
    this.voiceId = options.voiceId.trim();
    this.modelId = options.modelId.trim();
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxCacheEntries = options.maxCacheEntries ?? 200;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  private cacheKey(questionId: string, promptText: string): string {
    const hash = crypto.createHash("sha256").update(promptText).digest("hex").slice(0, 12);
    return `${questionId}:${hash}`;
  }

  getCachedAudio(questionId: string, promptText?: string): Buffer | undefined {
    if (promptText !== undefined) {
      return this.cache.get(this.cacheKey(questionId, promptText));
    }
    const prefix = `${questionId}:`;
    for (const [key, buf] of this.cache.entries()) {
      if (key.startsWith(prefix)) return buf;
    }
    return undefined;
  }

  /**
   * Kick off background synthesis for a question so audio is ready before it appears on screen.
   * Never throws.
   */
  prefetch(questionId: string, promptText: string): void {
    if (!this.isConfigured()) return;
    const key = this.cacheKey(questionId, promptText);
    if (this.cache.has(key) || this.inflight.has(key)) return;
    void this.getOrSynthesize(questionId, promptText).catch(() => null);
  }

  /**
   * Return cached MP3 audio for `(questionId, promptText)`, or synthesize via ElevenLabs TTS API.
   * Returns `null` if ElevenLabs is unconfigured, times out, or fails so the host can fall back cleanly.
   */
  async getOrSynthesize(questionId: string, promptText: string): Promise<Buffer | null> {
    if (!this.isConfigured()) {
      return null;
    }

    const key = this.cacheKey(questionId, promptText);
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }

    const promise = this.synthesize(key, questionId, promptText).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async synthesize(key: string, questionId: string, text: string): Promise<Buffer | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(this.voiceId)}`;
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "xi-api-key": this.apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: this.modelId,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        console.warn(`[tts] ElevenLabs returned HTTP ${res.status} for question "${questionId}"`);
        return null;
      }

      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length === 0) {
        return null;
      }

      // Simple FIFO eviction if cache exceeds bound
      if (this.cache.size >= this.maxCacheEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.cache.delete(oldestKey);
        }
      }
      this.cache.set(key, buffer);
      return buffer;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(`[tts] ElevenLabs request failed for question "${questionId}": ${reason}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Estimate a generous server-side safety cap (ms) for reading a question aloud.
 * Guarantees a disconnected or stalled host can never hang the round.
 */
export function estimateReadingCapMs(prompt: string): number {
  const words = prompt.trim().split(/\s+/).filter((w) => w.length > 0).length;
  // ~2.2 words/sec (~132 WPM) + 10s synthesis/playback cushion, clamped to [8s, 45s]
  const rawMs = Math.ceil((words / 2.2) * 1000) + 10_000;
  return Math.max(8_000, Math.min(45_000, rawMs));
}
