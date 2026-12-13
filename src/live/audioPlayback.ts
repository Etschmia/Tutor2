import { AUDIO_OUTPUT_SAMPLE_RATE } from './constants';
import { base64ToInt16, int16PcmToFloat32 } from './pcmUtils';

export interface AudioPlaybackOptions {
  /** Incoming PCM sample rate from Gemini Live API (defaults to 24000 Hz) */
  sampleRate?: number;
  /** Called when tutor audio playback starts or stops */
  onSpeakingChange?: (isSpeaking: boolean) => void;
  /** Injectable AudioContext factory for unit tests */
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
}

const INITIAL_LEAD_TIME_SEC = 0.02;

function createBrowserAudioContext(options?: AudioContextOptions): AudioContext {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Dieser Browser unterstützt die Web Audio API nicht.');
  }
  try {
    return new AudioCtx(options);
  } catch {
    return new AudioCtx();
  }
}

/**
 * Streams 24 kHz 16-bit mono PCM audio chunks from Gemini Live with gapless Web Audio scheduling
 * and instant flush/cancellation on barge-in (`interrupted`) or user Tutor-Stumm.
 */
export class AudioPlayback {
  private readonly sampleRate: number;
  private readonly onSpeakingChange?: (isSpeaking: boolean) => void;
  private readonly createAudioContextFn: (options?: AudioContextOptions) => AudioContext;

  private audioContext: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private muted = false;
  private speaking = false;

  constructor(options: AudioPlaybackOptions = {}) {
    this.sampleRate = options.sampleRate ?? AUDIO_OUTPUT_SAMPLE_RATE;
    this.onSpeakingChange = options.onSpeakingChange;
    this.createAudioContextFn = options.createAudioContext ?? createBrowserAudioContext;
  }

  /**
   * Initializes and unlocks the AudioContext (call from a user gesture when starting a session).
   */
  async resume(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  /**
   * Decodes Base64 24 kHz 16-bit little-endian PCM and queues it for gapless playback.
   */
  enqueueBase64Pcm(base64: string): void {
    if (this.muted || !base64) {
      return;
    }
    const pcm = base64ToInt16(base64);
    this.enqueuePcm(pcm);
  }

  /**
   * Queues a 24 kHz 16-bit mono PCM chunk for gapless Web Audio playback.
   */
  enqueuePcm(pcm: Int16Array): void {
    if (this.muted || pcm.length === 0) {
      return;
    }

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Autoplay unlock may still be pending
      });
    }

    const floatSamples = int16PcmToFloat32(pcm);
    const buffer = ctx.createBuffer(1, floatSamples.length, this.sampleRate);
    buffer.getChannelData(0).set(floatSamples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode!);

    const now = ctx.currentTime;
    const startTime =
      this.nextStartTime > now + 0.005 ? this.nextStartTime : now + INITIAL_LEAD_TIME_SEC;
    this.nextStartTime = startTime + buffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this.nextStartTime = 0;
        this.setSpeaking(false);
      }
    };

    source.start(startTime);
    this.setSpeaking(true);
  }

  /**
   * Instantly stops and discards all currently playing or scheduled audio chunks.
   * Used for Gemini Live barge-in (`serverContent.interrupted`) and Tutor-Stumm.
   */
  flush(): void {
    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Source may already have stopped
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.activeSources.clear();
    this.nextStartTime = 0;
    this.setSpeaking(false);
  }

  /**
   * Mutes or unmutes tutor audio. Enabling mute immediately flushes any active speech.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gainNode) {
      this.gainNode.gain.value = muted ? 0 : 1;
    }
    if (muted) {
      this.flush();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  getQueuedSourceCount(): number {
    return this.activeSources.size;
  }

  async close(): Promise<void> {
    this.flush();
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {
        // Ignore
      }
      this.gainNode = null;
    }
    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== 'closed') {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }

  private ensureContext(): AudioContext {
    if (!this.audioContext || this.audioContext.state === 'closed') {
      const ctx = this.createAudioContextFn({ sampleRate: this.sampleRate });
      const gain = ctx.createGain();
      gain.gain.value = this.muted ? 0 : 1;
      gain.connect(ctx.destination);
      this.audioContext = ctx;
      this.gainNode = gain;
    }
    return this.audioContext;
  }

  private setSpeaking(next: boolean): void {
    if (this.speaking !== next) {
      this.speaking = next;
      this.onSpeakingChange?.(next);
    }
  }
}
