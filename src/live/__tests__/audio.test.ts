import { afterEach, describe, expect, it, vi } from 'vitest';
import { AudioCapture } from '../audioCapture';
import { AudioPlayback } from '../audioPlayback';
import { int16ToBase64 } from '../pcmUtils';

function createMockAudioContext(currentTime = 0) {
  const createdSources: Array<{
    buffer: AudioBuffer | null;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }> = [];

  const gainNode = {
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  const sourceNode = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  const context = {
    state: 'running' as AudioContextState,
    currentTime,
    destination: {} as AudioDestinationNode,
    audioWorklet: {
      addModule: vi.fn().mockResolvedValue(undefined),
    },
    resume: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockImplementation(async () => {
      context.state = 'closed';
    }),
    createGain: vi.fn(() => gainNode),
    createMediaStreamSource: vi.fn(() => sourceNode),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const channelData = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => channelData,
      } as unknown as AudioBuffer;
    }),
    createBufferSource: vi.fn(() => {
      const bufSource = {
        buffer: null as AudioBuffer | null,
        start: vi.fn(),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      };
      createdSources.push(bufSource);
      return bufSource as unknown as AudioBufferSourceNode;
    }),
  };

  return { context, gainNode, sourceNode, createdSources };
}

describe('AudioCapture', () => {
  const originalMediaDevices = navigator.mediaDevices;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
    });
  });

  it('requests MacBook AEC/NS/AGC mic constraints, loads worklet, and emits PCM chunks', async () => {
    const track = { enabled: true, stop: vi.fn() };
    const stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream;

    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });

    const { context } = createMockAudioContext();
    const port = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      postMessage: vi.fn(),
    };
    const workletNode = {
      port,
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as unknown as AudioWorkletNode;

    const onPcmChunk = vi.fn();
    const onLevel = vi.fn();

    const capture = new AudioCapture(
      { onPcmChunk, onLevel },
      {
        workletUrl: '/audio-processor.js',
        createAudioContext: () => context as unknown as AudioContext,
        createWorkletNode: () => workletNode,
      },
    );

    await capture.start();

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    expect(context.audioWorklet.addModule).toHaveBeenCalledWith('/audio-processor.js');
    expect(capture.isRunning()).toBe(true);

    // Emit a mock worklet PCM chunk
    const pcm = new Int16Array([1000, -1000, 2000, -2000]);
    port.onmessage?.({ data: { type: 'audio', pcm, rms: 0.42 } } as MessageEvent);

    expect(onLevel).toHaveBeenCalledWith(0.42);
    expect(onPcmChunk).toHaveBeenCalledWith(pcm, int16ToBase64(pcm), 0.42);

    // Mute stops emissions and disables track
    capture.setMuted(true);
    expect(track.enabled).toBe(false);
    expect(port.postMessage).toHaveBeenCalledWith({ type: 'setMuted', muted: true });
    expect(onLevel).toHaveBeenLastCalledWith(0);

    onPcmChunk.mockClear();
    port.onmessage?.({ data: { type: 'audio', pcm, rms: 0.5 } } as MessageEvent);
    expect(onPcmChunk).not.toHaveBeenCalled();

    // Stop releases tracks and closes context
    await capture.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(capture.isRunning()).toBe(false);
  });

  it('H1: immediately stops late-resolving getUserMedia tracks if stop() was called while awaiting permission', async () => {
    const track = { enabled: true, stop: vi.fn() };
    const stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream;

    let resolveGetUserMedia!: (value: MediaStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveGetUserMedia = resolve;
        }),
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });

    const createAudioContext = vi.fn();
    const capture = new AudioCapture(
      { onPcmChunk: vi.fn() },
      { createAudioContext },
    );

    const startPromise = capture.start();
    // User clicks "Beenden" while browser mic permission dialog is still open
    await capture.stop();

    // Now the browser resolves getUserMedia with a live mic stream
    resolveGetUserMedia(stream);
    await startPromise;

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(createAudioContext).not.toHaveBeenCalled();
    expect(capture.isRunning()).toBe(false);
  });

  it('H1: stops stream and closes AudioContext if stop() is called while awaiting audioWorklet.addModule()', async () => {
    const track = { enabled: true, stop: vi.fn() };
    const stream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
      configurable: true,
    });

    const { context } = createMockAudioContext();
    let resolveAddModule!: () => void;
    context.audioWorklet.addModule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAddModule = resolve;
        }),
    );

    const capture = new AudioCapture(
      { onPcmChunk: vi.fn() },
      {
        createAudioContext: () => context as unknown as AudioContext,
      },
    );

    const startPromise = capture.start();
    await Promise.resolve();
    await Promise.resolve();

    await capture.stop();
    resolveAddModule();
    await startPromise;

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(capture.isRunning()).toBe(false);
  });
});

describe('AudioPlayback', () => {
  it('schedules 24 kHz PCM chunks sequentially and tracks speaking state', () => {
    const { context, createdSources } = createMockAudioContext(1.0);
    const onSpeakingChange = vi.fn();

    const playback = new AudioPlayback({
      onSpeakingChange,
      createAudioContext: () => context as unknown as AudioContext,
    });

    const chunk1 = new Int16Array(2400); // 0.1s at 24 kHz
    const chunk2 = new Int16Array(4800); // 0.2s at 24 kHz
    playback.enqueueBase64Pcm(int16ToBase64(chunk1));
    playback.enqueueBase64Pcm(int16ToBase64(chunk2));

    expect(createdSources).toHaveLength(2);
    expect(playback.isSpeaking()).toBe(true);
    expect(onSpeakingChange).toHaveBeenCalledWith(true);

    const firstStart = createdSources[0].start.mock.calls[0][0] as number;
    const secondStart = createdSources[1].start.mock.calls[0][0] as number;
    expect(firstStart).toBeCloseTo(1.02, 4);
    expect(secondStart).toBeCloseTo(1.12, 4);

    // Finish both chunks -> speaking transitions back to false
    createdSources[0].onended?.();
    expect(playback.isSpeaking()).toBe(true);
    createdSources[1].onended?.();
    expect(playback.isSpeaking()).toBe(false);
    expect(onSpeakingChange).toHaveBeenLastCalledWith(false);
  });

  it('instantly stops and clears queued sources on barge-in flush()', () => {
    const { context, createdSources } = createMockAudioContext(2.0);
    const onSpeakingChange = vi.fn();

    const playback = new AudioPlayback({
      onSpeakingChange,
      createAudioContext: () => context as unknown as AudioContext,
    });

    playback.enqueuePcm(new Int16Array(2400));
    playback.enqueuePcm(new Int16Array(2400));
    expect(playback.getQueuedSourceCount()).toBe(2);
    expect(playback.isSpeaking()).toBe(true);

    playback.flush();

    expect(createdSources[0].stop).toHaveBeenCalledTimes(1);
    expect(createdSources[1].stop).toHaveBeenCalledTimes(1);
    expect(createdSources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(playback.getQueuedSourceCount()).toBe(0);
    expect(playback.isSpeaking()).toBe(false);
    expect(onSpeakingChange).toHaveBeenLastCalledWith(false);
  });

  it('flushes immediately on Tutor-Stumm setMuted(true) and drops audio while muted', () => {
    const { context, gainNode, createdSources } = createMockAudioContext(0.5);
    const playback = new AudioPlayback({
      createAudioContext: () => context as unknown as AudioContext,
    });

    playback.enqueuePcm(new Int16Array(2400));
    expect(createdSources).toHaveLength(1);

    playback.setMuted(true);
    expect(gainNode.gain.value).toBe(0);
    expect(createdSources[0].stop).toHaveBeenCalledTimes(1);
    expect(playback.isSpeaking()).toBe(false);

    // Enqueueing while muted is ignored
    playback.enqueuePcm(new Int16Array(2400));
    expect(createdSources).toHaveLength(1);

    // Unmuting restores playback
    playback.setMuted(false);
    expect(gainNode.gain.value).toBe(1);
    playback.enqueuePcm(new Int16Array(2400));
    expect(createdSources).toHaveLength(2);
  });
});
