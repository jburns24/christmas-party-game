/**
 * Web Audio API countdown beep synthesizer with browser autoplay unlock.
 * No external audio files required.
 */

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

let sharedAudioCtx: AudioContext | null = null;

function ensureAudioContext(): AudioContext | null {
  if (sharedAudioCtx) return sharedAudioCtx;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Unlock/resume the shared AudioContext inside a user gesture (click, tap, keypress).
 * Safe to call repeatedly.
 */
export function unlockCountdownAudio(): void {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {
      // Browser still blocks audio until a trusted user gesture
    });
  }
}

/**
 * Play a short, crisp game-show countdown beep via Web Audio API.
 * Uses a slightly higher pitch on the final second so the room hears time running out.
 * No-ops silently if Web Audio is unavailable or not yet unlocked by a user gesture.
 */
export function playCountdownBeep(isFinalSecond: boolean): void {
  const ctx = sharedAudioCtx;
  if (!ctx) return;
  if (ctx.state !== "running") {
    void ctx.resume().catch(() => {});
    return;
  }

  try {
    const now = ctx.currentTime;
    const duration = isFinalSecond ? 0.2 : 0.14;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(isFinalSecond ? 1046.5 : 880, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isFinalSecond ? 0.26 : 0.2, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // Never interrupt gameplay if Web Audio throws
  }
}
