import crypto from "node:crypto";
import {
  DEFAULT_ELEVENLABS_BACKSTORY_TAGS,
  DEFAULT_ELEVENLABS_DELIVERY_TAGS,
  DEFAULT_ELEVENLABS_SIMILARITY_BOOST,
  DEFAULT_ELEVENLABS_STABILITY,
  DEFAULT_ELEVENLABS_STYLE,
} from "./config.js";

/**
 * ElevenLabs models that interpret inline bracketed audio tags (e.g. `[warmly, excited]`, `[chuckles]`).
 * Older models (v2 / turbo v2.5 / flash v2.5) speak bracketed text literally, so tags must be omitted there.
 */
export function supportsAudioTags(modelId: string): boolean {
  return /^eleven_v[34](?:$|_)/i.test(modelId.trim());
}

/**
 * Eleven v4 and Eleven v3 do not support the `style` exaggeration setting.
 */
export function supportsStyleSetting(modelId: string): boolean {
  return !/^eleven_v[34](?:$|_)/i.test(modelId.trim());
}

/**
 * Eleven v3 does not expose `similarity_boost`; Eleven v4, v4 Turbo, and v2 models do.
 */
export function supportsSimilarityBoost(modelId: string): boolean {
  return !/^eleven_v3(?:$|_)/i.test(modelId.trim());
}

/**
 * Prepend expressive audio tags only when the target model supports them and the text
 * does not already begin with an explicit bracketed audio tag.
 */
export function formatTextForModel(text: string, modelId: string, tags: string): string {
  const trimmedText = text.trim();
  const trimmedTags = tags.trim();
  if (!trimmedText || !trimmedTags || !supportsAudioTags(modelId)) {
    return trimmedText;
  }
  if (/^\[[^\]]+\]/.test(trimmedText)) {
    return trimmedText;
  }
  return `${trimmedTags} ${trimmedText}`;
}

export interface ElevenLabsVoiceSettings {
  stability: number;
  similarity_boost?: number;
  style?: number;
}

export interface TtsServiceOptions {
  apiKey: string;
  voiceId: string;
  modelId: string;
  stability?: number;
  similarityBoost?: number;
  style?: number;
  deliveryTags?: string;
  backstoryTags?: string;
  /** Timeout (ms) for live question prompt synthesis; kept under the reading safety cap so browser speech fallback can run. */
  timeoutMs?: number;
  /** Timeout (ms) for on-demand backstory synthesis (no reading safety cap). */
  backstoryTimeoutMs?: number;
  maxCacheEntries?: number;
  fetchImpl?: typeof fetch;
}

export class TtsService {
  private readonly apiKey: string;
  private readonly voiceId: string;
  private readonly modelId: string;
  private readonly stability: number;
  private readonly similarityBoost: number;
  private readonly style: number;
  private readonly deliveryTags: string;
  private readonly backstoryTags: string;
  private readonly timeoutMs: number;
  private readonly backstoryTimeoutMs: number;
  private readonly maxCacheEntries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, Buffer>();
  private readonly inflight = new Map<string, Promise<Buffer | null>>();

  constructor(options: TtsServiceOptions) {
    this.apiKey = options.apiKey.trim();
    this.voiceId = options.voiceId.trim();
    this.modelId = options.modelId.trim();
    this.stability = options.stability ?? DEFAULT_ELEVENLABS_STABILITY;
    this.similarityBoost = options.similarityBoost ?? DEFAULT_ELEVENLABS_SIMILARITY_BOOST;
    this.style = options.style ?? DEFAULT_ELEVENLABS_STYLE;
    this.deliveryTags = options.deliveryTags ?? DEFAULT_ELEVENLABS_DELIVERY_TAGS;
    this.backstoryTags = options.backstoryTags ?? DEFAULT_ELEVENLABS_BACKSTORY_TAGS;
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.backstoryTimeoutMs = options.backstoryTimeoutMs ?? 15_000;
    this.maxCacheEntries = options.maxCacheEntries ?? 200;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  private buildVoiceSettings(): ElevenLabsVoiceSettings {
    const settings: ElevenLabsVoiceSettings = {
      stability: this.stability,
    };
    if (supportsSimilarityBoost(this.modelId)) {
      settings.similarity_boost = this.similarityBoost;
    }
    if (supportsStyleSetting(this.modelId) && this.style > 0) {
      settings.style = this.style;
    }
    return settings;
  }

  private promptCacheKey(questionId: string, promptText: string): string {
    const hash = crypto.createHash("sha256").update(promptText).digest("hex").slice(0, 12);
    return `${questionId}:${hash}`;
  }

  private backstoryCacheKey(backstoryText: string): string {
    const normalized = backstoryText.trim();
    const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
    return `backstory:${hash}`;
  }

  getCachedAudio(questionId: string, promptText?: string): Buffer | undefined {
    if (promptText !== undefined) {
      return this.cache.get(this.promptCacheKey(questionId, promptText));
    }
    const prefix = `${questionId}:`;
    for (const [key, buf] of this.cache.entries()) {
      if (key.startsWith(prefix)) return buf;
    }
    return undefined;
  }

  getCachedBackstoryAudio(backstoryText: string): Buffer | undefined {
    return this.cache.get(this.backstoryCacheKey(backstoryText));
  }

  /**
   * Kick off background synthesis for a question so audio is ready before it appears on screen.
   * Never throws.
   */
  prefetch(questionId: string, promptText: string): void {
    if (!this.isConfigured()) return;
    const key = this.promptCacheKey(questionId, promptText);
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

    const key = this.promptCacheKey(questionId, promptText);
    const formatted = formatTextForModel(promptText, this.modelId, this.deliveryTags);
    return this.getOrSynthesizeByKey(key, `question "${questionId}"`, formatted, this.timeoutMs);
  }

  /**
   * Return cached MP3 audio keyed by backstory text, or synthesize via ElevenLabs TTS API
   * using storytelling delivery tags when the model supports them.
   */
  async getOrSynthesizeBackstory(backstoryText: string, label?: string): Promise<Buffer | null> {
    if (!this.isConfigured()) {
      return null;
    }

    const trimmed = backstoryText.trim();
    if (!trimmed) {
      return null;
    }

    const key = this.backstoryCacheKey(trimmed);
    const formatted = formatTextForModel(trimmed, this.modelId, this.backstoryTags);
    const logLabel = label ? `backstory for "${label}"` : "backstory";
    return this.getOrSynthesizeByKey(key, logLabel, formatted, this.backstoryTimeoutMs);
  }

  private async getOrSynthesizeByKey(
    key: string,
    logLabel: string,
    text: string,
    timeoutMs: number,
  ): Promise<Buffer | null> {
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }

    const promise = this.synthesize(key, logLabel, text, timeoutMs).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async synthesize(
    key: string,
    logLabel: string,
    text: string,
    timeoutMs: number,
  ): Promise<Buffer | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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
          voice_settings: this.buildVoiceSettings(),
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        console.warn(`[tts] ElevenLabs returned HTTP ${res.status} for ${logLabel}`);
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
      console.warn(`[tts] ElevenLabs request failed for ${logLabel}: ${reason}`);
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
