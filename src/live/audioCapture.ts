import { AUDIO_INPUT_SAMPLE_RATE } from './constants';
import { int16ToBase64 } from './pcmUtils';

export interface AudioCaptureCallbacks {
  /** Called for each captured 16 kHz mono Int16 PCM chunk when unmuted */
  onPcmChunk: (pcm: Int16Array, base64: string, rms: number) => void;
  /** Called with normalized microphone RMS level in [0, 1] */
  onLevel?: (rms: number) => void;
  /** Called if audio capture encounters an unrecoverable runtime error */
  onError?: (error: Error) => void;
}

export interface AudioCaptureOptions {
  /** URL of the AudioWorklet processor module (defaults to `${BASE_URL}audio-processor.js`) */
  workletUrl?: string;
  /** Target output PCM sample rate (defaults to 16000 Hz) */
  targetSampleRate?: number;
  /** Number of 16 kHz samples per emitted PCM chunk (defaults to 1024, ~64 ms) */
  chunkSize?: number;
  /** Injectable AudioContext constructor for testing */
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  /** Injectable AudioWorkletNode constructor for testing */
  createWorkletNode?: (
    context: AudioContext,
    name: string,
    options?: AudioWorkletNodeOptions,
  ) => AudioWorkletNode;
}

interface WorkletAudioMessage {
  type: 'audio';
  pcm: Int16Array;
  rms: number;
}

function defaultWorkletUrl(): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
  return `${base.replace(/\/+$/, '')}/audio-processor.js`;
}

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
    // Fallback if the device/browser refuses a custom sampleRate (worklet will resample to 16 kHz)
    return new AudioCtx();
  }
}

async function teardownLocalResources(
  stream: MediaStream | null,
  audioContext: AudioContext | null,
): Promise<void> {
  if (stream) {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore track stop errors
      }
    }
  }
  if (audioContext && audioContext.state !== 'closed') {
    try {
      await audioContext.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Captures microphone audio via AudioWorklet at 16 kHz 16-bit mono PCM.
 * Uses browser AEC/NS/AGC (`echoCancellation: true`, `noiseSuppression: true`,
 * `autoGainControl: true`) for smooth MacBook speaker barge-in without headphones.
 * Uses a generation counter so calling `stop()` during async startup (`getUserMedia`,
 * `resume`, `addModule`) immediately tears down late-arriving streams without leaking tracks.
 */
export class AudioCapture {
  private readonly callbacks: AudioCaptureCallbacks;
  private readonly workletUrl: string;
  private readonly targetSampleRate: number;
  private readonly chunkSize: number;
  private readonly createAudioContextFn: (options?: AudioContextOptions) => AudioContext;
  private readonly createWorkletNodeFn: (
    context: AudioContext,
    name: string,
    options?: AudioWorkletNodeOptions,
  ) => AudioWorkletNode;

  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGainNode: GainNode | null = null;

  private generation = 0;
  private muted = false;
  private running = false;

  constructor(callbacks: AudioCaptureCallbacks, options: AudioCaptureOptions = {}) {
    this.callbacks = callbacks;
    this.workletUrl = options.workletUrl ?? defaultWorkletUrl();
    this.targetSampleRate = options.targetSampleRate ?? AUDIO_INPUT_SAMPLE_RATE;
    this.chunkSize = options.chunkSize ?? 1024;
    this.createAudioContextFn = options.createAudioContext ?? createBrowserAudioContext;
    this.createWorkletNodeFn =
      options.createWorkletNode ??
      ((context, name, nodeOptions) => new AudioWorkletNode(context, name, nodeOptions));
  }

  async start(initialMuted = false): Promise<void> {
    if (this.running) {
      this.setMuted(initialMuted);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Mikrofonzugriff ist in diesem Browser nicht verfügbar (HTTPS oder localhost erforderlich).',
      );
    }

    const myGen = ++this.generation;
    this.muted = initialMuted;

    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;

    try {
      // Request native mic stream with full browser AEC/NS/AGC enabled for MacBook speaker barge-in.
      // Intentionally omit `sampleRate` here so macOS hardware AEC stays active; the worklet resamples to 16 kHz.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      if (this.generation !== myGen) {
        await teardownLocalResources(stream, null);
        return;
      }

      for (const track of stream.getAudioTracks()) {
        track.enabled = !this.muted;
      }

      audioContext = this.createAudioContextFn({ sampleRate: this.targetSampleRate });

      if (audioContext.state === 'suspended') {
        await audioContext.resume();
        if (this.generation !== myGen) {
          await teardownLocalResources(stream, audioContext);
          return;
        }
      }

      if (!audioContext.audioWorklet) {
        throw new Error('AudioWorklet wird von diesem Browser nicht unterstützt.');
      }

      await audioContext.audioWorklet.addModule(this.workletUrl);

      if (this.generation !== myGen) {
        await teardownLocalResources(stream, audioContext);
        return;
      }

      const sourceNode = audioContext.createMediaStreamSource(stream);
      const workletNode = this.createWorkletNodeFn(audioContext, 'pcm-audio-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        processorOptions: {
          targetSampleRate: this.targetSampleRate,
          chunkSize: this.chunkSize,
        },
      });

      // Keep the AudioWorklet active in Safari/WebKit without creating audible mic loopback
      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0;

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(audioContext.destination);

      workletNode.port.onmessage = (event: MessageEvent<WorkletAudioMessage>) => {
        if (this.generation !== myGen) {
          return;
        }
        const msg = event.data;
        if (!msg || msg.type !== 'audio' || !(msg.pcm instanceof Int16Array)) {
          return;
        }
        if (this.muted || !this.running) {
          return;
        }
        const rms = typeof msg.rms === 'number' ? Math.max(0, Math.min(1, msg.rms)) : 0;
        this.callbacks.onLevel?.(rms);
        try {
          const base64 = int16ToBase64(msg.pcm);
          this.callbacks.onPcmChunk(msg.pcm, base64, rms);
        } catch (err) {
          this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      };

      if (this.muted) {
        workletNode.port.postMessage({ type: 'setMuted', muted: true });
      }

      this.mediaStream = stream;
      this.audioContext = audioContext;
      this.sourceNode = sourceNode;
      this.workletNode = workletNode;
      this.silentGainNode = silentGain;
      this.running = true;
    } catch (err) {
      await teardownLocalResources(stream, audioContext);
      if (this.generation !== myGen) {
        // Cancelled by stop() while startup was in flight; do not touch newer generation or report error
        return;
      }
      await this.stop();
      throw this.formatCaptureError(err);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'setMuted', muted });
    }
    if (muted) {
      this.callbacks.onLevel?.(0);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  isRunning(): boolean {
    return this.running;
  }

  async stop(): Promise<void> {
    this.generation++;
    this.running = false;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.workletNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.sourceNode = null;
    }

    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      this.silentGainNode = null;
    }

    const stream = this.mediaStream;
    this.mediaStream = null;

    const ctx = this.audioContext;
    this.audioContext = null;

    await teardownLocalResources(stream, ctx);

    this.callbacks.onLevel?.(0);
  }

  private formatCaptureError(err: unknown): Error {
    if (err instanceof DOMException) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        return new Error('Mikrofonzugriff wurde verweigert. Bitte Mikrofon im Browser freigeben.');
      }
      if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        return new Error('Kein Mikrofon gefunden. Bitte Audioeingang prüfen.');
      }
      if (err.name === 'NotReadableError') {
        return new Error('Das Mikrofon wird bereits von einer anderen Anwendung verwendet.');
      }
    }
    if (err instanceof Error) {
      return err;
    }
    return new Error('Mikrofon konnte nicht gestartet werden.');
  }
}
