import { ThinkingLevel, type LiveCallbacks, type LiveServerMessage } from '@google/genai';
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIVE_SETTINGS, type LiveSettings } from '../../types/live';
import type { ToolExecutor } from '../../types/tools';
import type {
  AudioCaptureLike,
  AudioPlaybackLike,
  LiveConnectRequest,
  LiveSessionHandle,
} from '../geminiLiveClient';
import { useLiveSession } from '../useLiveSession';

function createMockDependencies() {
  let serverCallbacks: LiveCallbacks | null = null;
  const session: LiveSessionHandle = {
    sendRealtimeInput: vi.fn(),
    sendClientContent: vi.fn(),
    sendToolResponse: vi.fn(),
    sendContextUpdate: vi.fn(),
    close: vi.fn(),
  };

  const capture: AudioCaptureLike = {
    start: vi.fn(async () => undefined),
    setMuted: vi.fn(),
    isMuted: () => false,
    isRunning: () => true,
    stop: vi.fn(async () => undefined),
  };

  const playback: AudioPlaybackLike = {
    resume: vi.fn(async () => undefined),
    enqueueBase64Pcm: vi.fn(),
    enqueuePcm: vi.fn(),
    flush: vi.fn(),
    setMuted: vi.fn(),
    isMuted: () => false,
    isSpeaking: () => false,
    close: vi.fn(async () => undefined),
  };

  const connectSession = vi.fn(async (req: LiveConnectRequest) => {
    serverCallbacks = req.callbacks;
    req.callbacks.onopen?.();
    // SDK 3.9.0 ordering: setupComplete arrives BEFORE connect() resolves
    req.callbacks.onmessage({ setupComplete: {} } as LiveServerMessage);
    return session;
  });

  const emitServer = (msg: Partial<LiveServerMessage>) => {
    serverCallbacks?.onmessage(msg as LiveServerMessage);
  };

  return { session, capture, playback, connectSession, emitServer };
}

const TEST_SETTINGS: LiveSettings = {
  ...DEFAULT_LIVE_SETTINGS,
  apiKey: 'AIza-hook-test',
  inactivityMinutes: 10,
};

describe('useLiveSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks elapsed session time, mic/tutor mute toggles, skill-level updates, and cleans up on unmount', async () => {
    const deps = createMockDependencies();
    const toolExecutor: ToolExecutor = vi.fn(async (tool) => ({
      ok: true,
      tool,
      message: 'ok',
    }));

    const strictWrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    );

    const { result, rerender, unmount } = renderHook(
      ({ settings }) =>
        useLiveSession({
          settings,
          toolExecutor,
          clientOptions: {
            connectSession: deps.connectSession,
            createAudioCapture: () => deps.capture,
            createAudioPlayback: () => deps.playback,
          },
        }),
      { initialProps: { settings: TEST_SETTINGS }, wrapper: strictWrapper },
    );

    expect(result.current.state.status).toBe('disconnected');
    expect(result.current.state.elapsedSeconds).toBe(0);

    await act(async () => {
      await result.current.connect();
    });
    expect(result.current.state.status).toBe('connected');
    expect(deps.connectSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-4-live',
        config: expect.objectContaining({
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        }),
      }),
    );

    act(() => {
      deps.emitServer({ setupComplete: {} });
    });

    // Elapsed timer ticks every second while connected
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.state.elapsedSeconds).toBe(3);

    // Toggle mic mute (called exactly once even under React 19 StrictMode)
    act(() => {
      result.current.toggleMicMute();
    });
    expect(result.current.state.isMicMuted).toBe(true);
    expect(deps.capture.setMuted).toHaveBeenCalledTimes(1);
    expect(deps.capture.setMuted).toHaveBeenCalledWith(true);

    // Toggle tutor mute (called once for connect init + once for toggle, never doubled by StrictMode)
    (deps.playback.setMuted as ReturnType<typeof vi.fn>).mockClear();
    act(() => {
      result.current.toggleTutorMute();
    });
    expect(result.current.state.isTutorMuted).toBe(true);
    expect(deps.playback.setMuted).toHaveBeenCalledTimes(1);
    expect(deps.playback.setMuted).toHaveBeenCalledWith(true);

    // Mid-session skillLevel switch uses sendContextUpdate({ systemInstruction })
    rerender({ settings: { ...TEST_SETTINGS, skillLevel: 'advanced' } });
    expect(deps.session.sendContextUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemInstruction: expect.anything(),
      }),
    );

    // Unmount disconnects cleanly and releases mic
    unmount();
    expect(deps.session.close).toHaveBeenCalledTimes(1);
    expect(deps.capture.stop).toHaveBeenCalledTimes(1);
  });
});
