import {
  Behavior,
  FunctionResponseScheduling,
  InteractionStatus,
  Modality,
  ThinkingLevel,
  type LiveCallbacks,
  type LiveServerMessage,
} from '@google/genai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PositionBriefing } from '../../types/chess';
import { DEFAULT_LIVE_SETTINGS, type LiveSettings } from '../../types/live';
import type { ToolExecutionResult, ToolExecutor } from '../../types/tools';
import type { AudioCaptureCallbacks } from '../audioCapture';
import {
  GeminiLiveClient,
  formatCloseReason,
  type AudioCaptureLike,
  type AudioPlaybackLike,
  type LiveConnectRequest,
  type LiveSessionHandle,
} from '../geminiLiveClient';
import { int16ToBase64 } from '../pcmUtils';

function makeBriefing(
  summaryText = 'Zug 1. e4 | Italienische Partie | Stockfish +0.3',
): PositionBriefing {
  return {
    fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    turn: 'b',
    ply: 1,
    lastMove: {
      ply: 1,
      moveNumber: 1,
      color: 'w',
      sanEn: 'e4',
      sanDe: 'e4',
      uci: 'e2e4',
      from: 'e2',
      to: 'e4',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    },
    historySanDe: ['e4'],
    historySanEn: ['e4'],
    opening: { eco: 'B00', nameDe: 'Königsbauerneröffnung', nameEn: "King's Pawn Game" },
    stockfish: null,
    explorerMoves: [],
    traps: [],
    skillLevel: 'beginner',
    isCheck: false,
    isCheckmate: false,
    isStalemate: false,
    isDraw: false,
    summaryText,
  };
}

function makeMockSession(): LiveSessionHandle {
  return {
    sendRealtimeInput: vi.fn(),
    sendClientContent: vi.fn(),
    sendToolResponse: vi.fn(),
    sendContextUpdate: vi.fn(),
    close: vi.fn(),
  };
}

function makeMockCapture(startImpl?: (initialMuted?: boolean) => Promise<void>): AudioCaptureLike {
  let micMuted = false;
  let micRunning = false;
  return {
    start: vi.fn(async (initialMuted = false) => {
      micMuted = initialMuted;
      if (startImpl) {
        await startImpl(initialMuted);
      }
      micRunning = true;
    }),
    setMuted: vi.fn((muted: boolean) => {
      micMuted = muted;
    }),
    isMuted: () => micMuted,
    isRunning: () => micRunning,
    stop: vi.fn(async () => {
      micRunning = false;
    }),
  };
}

function makeMockPlayback(onSpeakingChange?: (speaking: boolean) => void) {
  let tutorMuted = false;
  let tutorSpeaking = false;
  const playback: AudioPlaybackLike & { finishPlayback: () => void } = {
    resume: vi.fn(async () => undefined),
    enqueueBase64Pcm: vi.fn(() => {
      if (!tutorMuted && !tutorSpeaking) {
        tutorSpeaking = true;
        onSpeakingChange?.(true);
      }
    }),
    enqueuePcm: vi.fn(),
    flush: vi.fn(() => {
      if (tutorSpeaking) {
        tutorSpeaking = false;
        onSpeakingChange?.(false);
      }
    }),
    setMuted: vi.fn((muted: boolean) => {
      tutorMuted = muted;
      if (muted && tutorSpeaking) {
        tutorSpeaking = false;
        onSpeakingChange?.(false);
      }
    }),
    isMuted: () => tutorMuted,
    isSpeaking: () => tutorSpeaking,
    close: vi.fn(async () => {
      tutorSpeaking = false;
    }),
    finishPlayback: () => {
      if (tutorSpeaking) {
        tutorSpeaking = false;
        onSpeakingChange?.(false);
      }
    },
  };
  return playback;
}

interface PreSetupFailureSpec {
  code: number;
  reason: string;
  sdkMessage?: string;
}

/**
 * Harness faithful to `@google/genai@3.9.0` Live SDK ordering:
 * - Normal connect: fires `onopen` -> `onmessage({ setupComplete })` -> THEN resolves `connectSession` Promise (R1).
 * - Pre-setup close error: fires `onopen` -> `onclose(event)` -> AND rejects `connectSession` Promise (R3).
 */
function createHarness(options?: {
  toolExecutor?: ToolExecutor;
  thinkingLevel?: ThinkingLevel;
  attachInactivityCallback?: boolean;
  micPauseSuspendMs?: number;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
  /** Optional per-attempt behavior overrides (index = 0-based connect attempt) */
  attemptBehavior?: (
    attemptIndex: number,
    req: LiveConnectRequest,
  ) =>
    | { type: 'deferSetup' }
    | { type: 'failBeforeSetup'; failure: PreSetupFailureSpec }
    | undefined;
}) {
  let captureCallbacks: AudioCaptureCallbacks | null = null;
  const connectRequests: LiveConnectRequest[] = [];
  const sessions: LiveSessionHandle[] = [];
  const serverCallbacksList: LiveCallbacks[] = [];
  const pendingDeferredSetups: Array<{
    complete: () => void;
    fail: (failure: PreSetupFailureSpec) => void;
  }> = [];

  const capture = makeMockCapture();
  let playback!: ReturnType<typeof makeMockPlayback>;

  const toolExecutor =
    options?.toolExecutor ??
    vi.fn<ToolExecutor>(async (tool, _args): Promise<ToolExecutionResult> => ({
      ok: true,
      tool,
      message: `${tool} angewendet`,
    }));

  const statusChanges: string[] = [];
  const errors: Array<string | null> = [];
  const onInterrupted = vi.fn();
  const onInactivityDisconnect = vi.fn();
  const onToolResult = vi.fn();

  const connectSession = vi.fn((req: LiveConnectRequest) => {
    const attemptIndex = connectRequests.length;
    connectRequests.push(req);
    serverCallbacksList.push(req.callbacks);
    const behavior = options?.attemptBehavior?.(attemptIndex, req);

    if (behavior?.type === 'failBeforeSetup') {
      const { code, reason, sdkMessage } = behavior.failure;
      req.callbacks.onopen?.();
      req.callbacks.onclose?.({ code, reason } as CloseEvent);
      return Promise.reject(
        new Error(
          sdkMessage ??
            `Live connection closed before setup completed (code ${code}): ${reason}`,
        ),
      );
    }

    if (behavior?.type === 'deferSetup') {
      req.callbacks.onopen?.();
      return new Promise<LiveSessionHandle>((resolve, reject) => {
        pendingDeferredSetups.push({
          complete: () => {
            const s = makeMockSession();
            sessions.push(s);
            // SDK 3.9.0 order: delivers setupComplete BEFORE resolving connect() promise
            req.callbacks.onmessage({ setupComplete: {} } as LiveServerMessage);
            resolve(s);
          },
          fail: ({ code, reason, sdkMessage }) => {
            req.callbacks.onclose?.({ code, reason } as CloseEvent);
            reject(
              new Error(
                sdkMessage ??
                  `Live connection closed before setup completed (code ${code}): ${reason}`,
              ),
            );
          },
        });
      });
    }

    // Default SDK 3.9.0 order: onopen -> onmessage({ setupComplete }) -> resolve(session)
    const s = makeMockSession();
    sessions.push(s);
    req.callbacks.onopen?.();
    req.callbacks.onmessage({ setupComplete: {} } as LiveServerMessage);
    return Promise.resolve(s);
  });

  const client = new GeminiLiveClient({
    toolExecutor,
    thinkingLevel: options?.thinkingLevel,
    micPauseSuspendMs: options?.micPauseSuspendMs,
    maxReconnectAttempts: options?.maxReconnectAttempts,
    reconnectBaseDelayMs: options?.reconnectBaseDelayMs,
    callbacks: {
      onStatusChange: (s) => statusChanges.push(s),
      onError: (e) => errors.push(e),
      onInterrupted,
      onInactivityDisconnect:
        options?.attachInactivityCallback === false ? undefined : onInactivityDisconnect,
      onToolResult,
    },
    connectSession,
    createAudioCapture: (cb) => {
      captureCallbacks = cb;
      return capture;
    },
    createAudioPlayback: (opt) => {
      playback = makeMockPlayback(opt?.onSpeakingChange);
      return playback;
    },
  });

  const emitServer = (msg: Partial<LiveServerMessage>, socketIndex = -1) => {
    const cb =
      socketIndex >= 0
        ? serverCallbacksList[socketIndex]
        : serverCallbacksList[serverCallbacksList.length - 1];
    cb?.onmessage(msg as LiveServerMessage);
  };

  const emitMic = (pcm: Int16Array, rms: number) => {
    captureCallbacks?.onPcmChunk(pcm, int16ToBase64(pcm), rms);
  };

  return {
    client,
    connectSession,
    connectRequests,
    sessions,
    pendingDeferredSetups,
    get session() {
      return sessions[sessions.length - 1];
    },
    capture,
    get playback() {
      return playback;
    },
    toolExecutor,
    statusChanges,
    errors,
    onInterrupted,
    onInactivityDisconnect,
    onToolResult,
    emitServer,
    emitMic,
    getLastConnectRequest: () => connectRequests[connectRequests.length - 1] ?? null,
    getServerCallbacks: (idx = -1) =>
      idx >= 0 ? serverCallbacksList[idx] : serverCallbacksList[serverCallbacksList.length - 1],
  };
}

const VALID_SETTINGS: LiveSettings = {
  ...DEFAULT_LIVE_SETTINGS,
  apiKey: 'AIza-test-key-123',
  voice: 'Aoede',
  model: 'gemini-4-live',
  thinkingLevel: 'MINIMAL',
  skillLevel: 'beginner',
  inactivityMinutes: 10,
};

describe('formatCloseReason (H7)', () => {
  it('classifies server reason text before close codes and preserves original server message', () => {
    const inactivity = formatCloseReason({
      code: 1008,
      reason: 'Session closed due to client inactivity.',
    });
    expect(inactivity).toContain('Inaktivität');
    expect(inactivity).toContain('Session closed due to client inactivity.');
    expect(inactivity).not.toContain('API-Key ungültig');

    const badModel = formatCloseReason({
      code: 1008,
      reason:
        'models/foo is not found for API version v1beta, or is not supported for bidiGenerateContent.',
    });
    expect(badModel).toContain('Modell');
    expect(badModel).toContain('models/foo is not found');
    expect(badModel).not.toContain('API-Key ungültig');

    const quota = formatCloseReason({
      code: 1011,
      reason: 'You exceeded your current quota for this model',
    });
    expect(quota).toContain('Kontingent');
    expect(quota).toContain('You exceeded your current quota for this model');
    expect(quota).not.toContain('Modell- oder Konfigurationsfehler');

    const badKey = formatCloseReason({
      code: 1008,
      reason: 'API key not valid',
    });
    expect(badKey).toContain('API-Key ungültig');
    expect(badKey).toContain('API key not valid');
  });
});

describe('GeminiLiveClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects connection with German error when API key is missing', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, apiKey: '   ' });

    expect(h.client.getStatus()).toBe('error');
    expect(h.errors.at(-1)).toContain('API-Key');
    expect(h.getLastConnectRequest()).toBeNull();
  });

  it('configures Live setup properly for gemini-4-live MINIMAL/LOW, gemini-3.1 (M6), and custom models', async () => {
    const h = createHarness();

    await h.client.connect(VALID_SETTINGS);
    const req1 = h.getLastConnectRequest();
    expect(req1?.model).toBe('gemini-4-live');
    expect(req1?.config.responseModalities).toEqual([Modality.AUDIO]);
    expect(req1?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Aoede');
    expect(req1?.config.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.MINIMAL);
    expect(req1?.config.sessionResumption).toEqual({});
    const decls1 = (
      req1?.config.tools as Array<{ functionDeclarations?: Array<{ behavior?: Behavior }> }>
    )?.[0]?.functionDeclarations;
    expect(decls1).toHaveLength(5);
    expect(decls1?.every((d) => d.behavior === Behavior.NON_BLOCKING)).toBe(true);

    await h.client.connect({
      ...VALID_SETTINGS,
      model: 'gemini-4-live',
      thinkingLevel: 'LOW',
      voice: 'Puck',
    });
    const req2 = h.getLastConnectRequest();
    expect(req2?.config.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.LOW);
    expect(req2?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Puck');
    const decls2 = (
      req2?.config.tools as Array<{ functionDeclarations?: Array<{ behavior?: Behavior }> }>
    )?.[0]?.functionDeclarations;
    expect(decls2?.every((d) => d.behavior === Behavior.NON_BLOCKING)).toBe(true);

    // M6: gemini-3.1-flash-live-preview omits NON_BLOCKING behavior
    await h.client.connect({
      ...VALID_SETTINGS,
      model: 'gemini-3.1-flash-live-preview',
    });
    const req3 = h.getLastConnectRequest();
    const decls3 = (
      req3?.config.tools as Array<{ functionDeclarations?: Array<{ behavior?: Behavior }> }>
    )?.[0]?.functionDeclarations;
    expect(decls3?.every((d) => d.behavior === undefined)).toBe(true);

    // Custom model without thinking support omits thinkingConfig
    await h.client.connect({ ...VALID_SETTINGS, model: 'custom-audio-preview' });
    const req4 = h.getLastConnectRequest();
    expect(req4?.config.thinkingConfig).toBeUndefined();
  });

  it('R1: sends initial board briefing immediately when SDK 3.9.0 delivers setupComplete BEFORE resolving connect()', async () => {
    const h = createHarness();
    const initial = makeBriefing('1. e4 | Königsbauerneröffnung');

    await h.client.connect(VALID_SETTINGS, { initialBriefing: initial });

    expect(h.client.getStatus()).toBe('connected');
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\n1. e4 | Königsbauerneröffnung' }] }],
      turnComplete: false,
    });
  });

  it('R1 + M1: flushes board briefing and skillLevel updates made before deferred setupComplete resolves', async () => {
    const h = createHarness({
      attemptBehavior: (idx) => (idx === 0 ? { type: 'deferSetup' } : undefined),
    });

    const connectPromise = h.client.connect(VALID_SETTINGS, {
      initialBriefing: makeBriefing('Ausgangsstellung'),
    });
    // Wait for disconnect + resume + capture.start microtasks so openSocket() has entered connectSession()
    for (let i = 0; i < 6 && h.pendingDeferredSetups.length === 0; i++) {
      await Promise.resolve();
    }
    expect(h.pendingDeferredSetups).toHaveLength(1);

    // User plays 1. e4 and switches to advanced while setup is still in flight
    h.client.sendBoardUpdate(makeBriefing('[BRETT-UPDATE | Fortgeschritten]\nNutzerzug: 1. e4'), {
      promptTutor: true,
    });
    h.client.sendSkillLevelUpdate('advanced');

    // SDK 3.9.0 completes setup (setupComplete arrives before promise resolves!)
    h.pendingDeferredSetups[0].complete();
    await connectPromise;

    expect(h.session.sendContextUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        systemInstruction: expect.anything(),
      }),
    );
    expect(h.session.sendClientContent).toHaveBeenLastCalledWith({
      turns: [
        {
          role: 'user',
          parts: [{ text: '[BRETT-UPDATE | Fortgeschritten]\nNutzerzug: 1. e4' }],
        },
      ],
      turnComplete: true,
    });
  });

  it('R3 (first connect): preserves German H7 error when SDK 3.9.0 fires onclose AND rejects connect() before setup', async () => {
    const h = createHarness({
      attemptBehavior: () => ({
        type: 'failBeforeSetup',
        failure: {
          code: 1007,
          reason: 'API key not valid. Please pass a valid API key.',
        },
      }),
    });

    await h.client.connect(VALID_SETTINGS);

    expect(h.client.getStatus()).toBe('error');
    expect(h.connectSession).toHaveBeenCalledTimes(1);
    const finalError = h.errors.at(-1) ?? '';
    expect(finalError).toContain('API-Key ungültig');
    expect(finalError).toContain('API key not valid');
    expect(finalError).not.toMatch(/^Live connection closed before setup completed/);
    expect(h.capture.stop).toHaveBeenCalled();
    expect(h.playback.close).toHaveBeenCalled();
  });

  it('R3 (reconnect): fatal quota error during reconnect stops immediately with German message and no zombie session', async () => {
    const h = createHarness({
      maxReconnectAttempts: 3,
      reconnectBaseDelayMs: 100,
      attemptBehavior: (idx) =>
        idx >= 1
          ? {
              type: 'failBeforeSetup',
              failure: {
                code: 1011,
                reason: 'You exceeded your current quota for this model',
              },
            }
          : undefined,
    });

    await h.client.connect(VALID_SETTINGS);
    expect(h.client.getStatus()).toBe('connected');

    // Server sends goAway -> triggers reconnect attempt #1 which fails pre-setup with fatal quota 1011
    h.emitServer({ goAway: {} });
    await vi.advanceTimersByTimeAsync(2000);

    // Must NOT retry after fatal quota error (only 1 initial + 1 failed reconnect = 2 total calls)
    expect(h.connectSession).toHaveBeenCalledTimes(2);
    expect(h.client.getStatus()).toBe('error');
    const finalError = h.errors.at(-1) ?? '';
    expect(finalError).toContain('Kontingent');
    expect(finalError).not.toMatch(/^Live connection closed before setup completed/);
    expect(h.capture.stop).toHaveBeenCalled();
  });

  it('R2: automatic goAway reconnect cycles without user activity MUST NOT reset inactivity timeout', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 10 });
    h.emitServer({
      sessionResumptionUpdate: { resumable: true, newHandle: 'handle-1' },
    });

    // Advance 9.5 min -> goAway triggers automatic reconnect (NO user activity!)
    await vi.advanceTimersByTimeAsync(9.5 * 60_000);
    expect(h.client.getStatus()).toBe('connected');

    h.emitServer({ goAway: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(h.client.getStatus()).toBe('connected');
    expect(h.connectSession).toHaveBeenCalledTimes(2);

    // Advance just 0.5 more min (total 10 min since last real activity) -> MUST auto-disconnect!
    await vi.advanceTimersByTimeAsync(0.5 * 60_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(10);
  });

  it('R6: repeated post-setup 1011 drops stop after maxReconnectAttempts instead of looping infinitely', async () => {
    const h = createHarness({
      maxReconnectAttempts: 3,
      reconnectBaseDelayMs: 100,
    });

    await h.client.connect(VALID_SETTINGS);
    expect(h.client.getStatus()).toBe('connected');

    // Simulate server accepting setup then dropping 50ms later with 1011 Internal error on every attempt
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(50);
      if (h.client.getStatus() === 'error') {
        break;
      }
      h.getServerCallbacks()?.onclose?.({ code: 1011, reason: 'Internal error' } as CloseEvent);
      await vi.advanceTimersByTimeAsync(2000);
    }

    // 1 initial connect + 3 retries = 4 total connects, then stops in error state
    expect(h.connectSession).toHaveBeenCalledTimes(4);
    expect(h.client.getStatus()).toBe('error');
    expect(h.errors.at(-1)).toContain('1011');
  });

  it('H2: rapid connect-1 -> cancel -> connect-2 cleans up only connect-1 and leaves connect-2 intact', async () => {
    let resolveFirstCapture!: () => void;
    const capture1 = makeMockCapture(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstCapture = resolve;
        }),
    );
    const capture2 = makeMockCapture();
    const playback1 = makeMockPlayback();
    const playback2 = makeMockPlayback();

    const captures = [capture1, capture2];
    const playbacks = [playback1, playback2];
    let captureIdx = 0;
    let playbackIdx = 0;

    const session2 = makeMockSession();
    const connectSession = vi.fn(async (req: LiveConnectRequest) => {
      req.callbacks.onopen?.();
      req.callbacks.onmessage({ setupComplete: {} } as LiveServerMessage);
      return session2;
    });

    const client = new GeminiLiveClient({
      toolExecutor: vi.fn(async (tool) => ({ ok: true, tool, message: 'ok' })),
      connectSession,
      createAudioCapture: () => captures[captureIdx++],
      createAudioPlayback: () => playbacks[playbackIdx++],
    });

    const connect1Promise = client.connect(VALID_SETTINGS);
    await Promise.resolve();
    await Promise.resolve();

    await client.disconnect();
    const connect2Promise = client.connect(VALID_SETTINGS);
    await connect2Promise;

    expect(client.getStatus()).toBe('connected');
    expect(capture2.stop).not.toHaveBeenCalled();
    expect(playback2.close).not.toHaveBeenCalled();

    resolveFirstCapture();
    await connect1Promise;

    expect(capture1.stop).toHaveBeenCalled();
    expect(playback1.close).toHaveBeenCalled();
    expect(capture2.stop).not.toHaveBeenCalled();
    expect(playback2.close).not.toHaveBeenCalled();
    expect(client.getStatus()).toBe('connected');
  });

  it('streams 16 kHz mic PCM chunks and plays 24 kHz incoming audio with instant barge-in flush', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);

    const micPcm = new Int16Array([500, -500, 1000, -1000]);
    h.emitMic(micPcm, 0.08);

    expect(h.session.sendRealtimeInput).toHaveBeenCalledWith({
      audio: {
        data: int16ToBase64(micPcm),
        mimeType: 'audio/pcm;rate=16000',
      },
    });

    const tutorAudioBase64 = int16ToBase64(new Int16Array([100, 200, 300]));
    h.emitServer({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: tutorAudioBase64,
              },
            },
          ],
        },
      },
    });
    expect(h.playback.enqueueBase64Pcm).toHaveBeenCalledWith(tutorAudioBase64);

    h.emitServer({
      serverContent: {
        interrupted: true,
      },
    });
    expect(h.playback.flush).toHaveBeenCalledTimes(1);
    expect(h.onInterrupted).toHaveBeenCalledTimes(1);
  });

  it('dispatches board tools with SILENT/WHEN_IDLE scheduling and includes durationMs on demonstrate_line (M9)', async () => {
    const toolExecutor = vi.fn<ToolExecutor>(async (name, args): Promise<ToolExecutionResult> => {
      if (name === 'highlight_squares') {
        return {
          ok: true,
          tool: 'highlight_squares',
          message: 'Felder e4, d5 markiert',
        };
      }
      if (name === 'demonstrate_line') {
        return {
          ok: true,
          tool: 'demonstrate_line',
          message: 'Variante gestartet',
          durationMs: 2700,
          demonstration: {
            id: 'demo-1',
            moves: ['Nxe5', 'Qe7'],
            movesDe: ['Sxe5', 'De7'],
            fens: ['fen1', 'fen2'],
            startFen: 'fen0',
            returnToCurrent: true,
            stepDelayMs: 900,
          },
        };
      }
      if (name === 'play_move') {
        return {
          ok: false,
          tool: 'play_move',
          message: `Ungültiger Zug "${String(args.move)}" in der aktuellen Stellung.`,
        };
      }
      return { ok: true, tool: name, message: 'ok' };
    });

    const h = createHarness({ toolExecutor });
    await h.client.connect(VALID_SETTINGS);

    h.emitServer({
      toolCall: {
        functionCalls: [
          {
            id: 'call-1',
            name: 'highlight_squares',
            args: { squares: ['e4', 'd5'], color: 'green' },
          },
        ],
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.session.sendToolResponse).toHaveBeenCalledWith({
      functionResponses: [
        {
          id: 'call-1',
          name: 'highlight_squares',
          response: { ok: true, message: 'Felder e4, d5 markiert' },
          scheduling: FunctionResponseScheduling.SILENT,
        },
      ],
    });

    h.emitServer({
      toolCall: {
        functionCalls: [
          { id: 'call-demo', name: 'demonstrate_line', args: { moves: ['Nxe5', 'Qe7'] } },
        ],
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.session.sendToolResponse).toHaveBeenLastCalledWith({
      functionResponses: [
        {
          id: 'call-demo',
          name: 'demonstrate_line',
          response: {
            ok: true,
            message: 'Variante gestartet',
            demonstratedMovesDe: ['Sxe5', 'De7'],
            returnToCurrent: true,
            durationMs: 2700,
          },
          scheduling: FunctionResponseScheduling.SILENT,
        },
      ],
    });

    h.emitServer({
      toolCall: {
        functionCalls: [{ id: 'call-2', name: 'play_move', args: { move: 'Qh9' } }],
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.session.sendToolResponse).toHaveBeenLastCalledWith({
      functionResponses: [
        {
          id: 'call-2',
          name: 'play_move',
          response: {
            ok: false,
            message: 'Ungültiger Zug "Qh9" in der aktuellen Stellung.',
          },
          scheduling: FunctionResponseScheduling.WHEN_IDLE,
        },
      ],
    });
    expect(h.onToolResult).toHaveBeenCalledTimes(3);
  });

  it('catches unknown tools/exceptions gracefully, omits scheduling on LOW thinking, and respects toolCallCancellation', async () => {
    let resolveDelayed!: (res: ToolExecutionResult) => void;
    const delayedPromise = new Promise<ToolExecutionResult>((resolve) => {
      resolveDelayed = resolve;
    });

    const toolExecutor: ToolExecutor = vi.fn((name) => {
      if (name === 'draw_arrows') {
        throw new Error('Kaputte Pfeil-Eingabe');
      }
      return delayedPromise;
    });

    const h = createHarness({ toolExecutor });
    await h.client.connect({ ...VALID_SETTINGS, model: 'gemini-4-live', thinkingLevel: 'LOW' });

    h.emitServer({
      toolCall: {
        functionCalls: [
          { id: 'bad-1', name: 'hack_board', args: {} },
          { id: 'throw-1', name: 'draw_arrows', args: {} },
          { id: 'cancel-1', name: 'clear_annotations', args: {} },
        ],
      },
    });

    h.emitServer({ toolCallCancellation: { ids: ['cancel-1'] } });
    resolveDelayed({ ok: true, tool: 'clear_annotations', message: 'cleared' });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const calls = (h.session.sendToolResponse as ReturnType<typeof vi.fn>).mock.calls;
    const sentIds = calls.map((c) => c[0].functionResponses[0].id);
    expect(sentIds).toContain('bad-1');
    expect(sentIds).toContain('throw-1');
    expect(sentIds).not.toContain('cancel-1');

    for (const c of calls) {
      expect(c[0].functionResponses[0].scheduling).toBeUndefined();
      expect(c[0].functionResponses[0].response.ok).toBe(false);
    }
  });

  it('H5 + R10: defers promptTutor while tutor speaks and waits for interactionStatus IDLE on LOW thinking', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, thinkingLevel: 'LOW' });

    // Tutor starts speaking with background reasoning IN_PROGRESS
    h.emitServer({
      serverContent: {
        interactionStatus: InteractionStatus.IN_PROGRESS,
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: int16ToBase64(new Int16Array([100, 200])),
              },
            },
          ],
        },
      },
    });

    h.client.sendBoardUpdate(makeBriefing('Nutzerzug: 2. Sf3'), { promptTutor: true });
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nNutzerzug: 2. Sf3' }] }],
      turnComplete: false,
    });

    // turnComplete + playback end while interactionStatus is still IN_PROGRESS -> must wait for IDLE!
    h.emitServer({
      serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IN_PROGRESS },
    });
    h.playback.finishPlayback();
    expect(h.session.sendClientContent).toHaveBeenCalledTimes(1);

    // Once interactionStatus transitions to IDLE -> deferred prompt fires
    h.emitServer({ serverContent: { interactionStatus: InteractionStatus.IDLE } });
    expect(h.session.sendClientContent).toHaveBeenLastCalledWith({ turnComplete: true });
  });

  it('R10: uses sendClientContent fallback instead of sendContextUpdate on gemini-3.1-flash-live-preview', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, model: 'gemini-3.1-flash-live-preview' });

    h.client.sendSkillLevelUpdate('advanced');

    expect(h.session.sendContextUpdate).not.toHaveBeenCalled();
    expect(h.session.sendClientContent).toHaveBeenCalledWith(
      expect.objectContaining({
        turnComplete: false,
      }),
    );
  });

  it('R5: goAway waits for tutor to finish speaking (bounded by timeLeft) and preserves deferredPromptAfterTurn across reconnect', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);
    h.emitServer({
      sessionResumptionUpdate: { resumable: true, newHandle: 'resume-r5' },
    });

    // Tutor is speaking; user plays a move (deferred prompt)
    h.emitServer({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: int16ToBase64(new Int16Array([100, 200])),
              },
            },
          ],
        },
      },
    });
    h.client.sendBoardUpdate(makeBriefing('Nutzerzug: 2. Sf3'), { promptTutor: true });

    // Server sends goAway with 50s left while tutor is still mid-sentence -> MUST wait, NOT cut off!
    h.emitServer({ goAway: { timeLeft: '50s' } });
    await Promise.resolve();
    expect(h.connectSession).toHaveBeenCalledTimes(1);
    expect(h.client.getStatus()).toBe('connected');

    // Tutor finishes speaking -> now goAway reconnect proceeds and preserves promptTutor: true!
    h.emitServer({ serverContent: { turnComplete: true } });
    h.playback.finishPlayback();
    await Promise.resolve();
    await Promise.resolve();

    expect(h.connectSession).toHaveBeenCalledTimes(2);
    expect(h.getLastConnectRequest()?.config.sessionResumption).toEqual({
      handle: 'resume-r5',
    });
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nNutzerzug: 2. Sf3' }] }],
      turnComplete: true,
    });
  });

  it('R5: mic-pause 90s timer resets on board updates and does not suspend mid-sentence while tutor is speaking', async () => {
    const h = createHarness({ micPauseSuspendMs: 90_000 });
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 10 });
    h.emitServer({
      sessionResumptionUpdate: { resumable: true, newHandle: 'pause-r5' },
    });

    // Pause mic
    h.client.setMicMuted(true);

    // At 60s, user makes a move on the board (sends client message -> resets 90s timer!)
    await vi.advanceTimersByTimeAsync(60_000);
    h.client.sendBoardUpdate(makeBriefing('1. e4'), { promptTutor: true });

    // 40s later (100s since mute, only 40s since board update) -> MUST still be connected, not suspended!
    await vi.advanceTimersByTimeAsync(40_000);
    expect(h.client.isSuspendedForMicPause()).toBe(false);

    // Tutor starts speaking at 85s after board update; at 90s tutor is STILL speaking -> must NOT cut off!
    await vi.advanceTimersByTimeAsync(45_000);
    h.emitServer({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: int16ToBase64(new Int16Array([100, 200])),
              },
            },
          ],
        },
      },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.client.isSuspendedForMicPause()).toBe(false);

    // Tutor finishes speaking -> timer resumes and suspends cleanly 90s later
    h.emitServer({ serverContent: { turnComplete: true } });
    h.playback.finishPlayback();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.isSuspendedForMicPause()).toBe(true);
  });

  it('H4: reconnects seamlessly on goAway using Session Resumption handle while keeping mic & playback alive', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);
    h.client.sendBoardUpdate(makeBriefing('1. e4 e5'));

    h.emitServer({
      sessionResumptionUpdate: {
        resumable: true,
        newHandle: 'resume-handle-xyz',
      },
    });
    expect(h.client.getResumptionHandle()).toBe('resume-handle-xyz');

    h.emitServer({ goAway: {} });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.statusChanges).toContain('reconnecting');
    expect(h.capture.stop).not.toHaveBeenCalled();
    expect(h.playback.close).not.toHaveBeenCalled();
    expect(h.connectSession).toHaveBeenCalledTimes(2);
    expect(h.getLastConnectRequest()?.config.sessionResumption).toEqual({
      handle: 'resume-handle-xyz',
    });
    expect(h.client.getStatus()).toBe('connected');
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\n1. e4 e5' }] }],
      turnComplete: false,
    });
  });

  it('H4: retries transient close with backoff and aborts immediately on disconnect()', async () => {
    const h = createHarness({ maxReconnectAttempts: 2, reconnectBaseDelayMs: 200 });
    await h.client.connect(VALID_SETTINGS);

    h.getServerCallbacks()?.onclose?.({ code: 1006, reason: '' } as CloseEvent);
    expect(h.client.getStatus()).toBe('reconnecting');
    expect(h.capture.stop).not.toHaveBeenCalled();

    await h.client.disconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.connectSession).toHaveBeenCalledTimes(1);
    expect(h.capture.stop).toHaveBeenCalledTimes(1);
  });

  it('H3 + R1: suspends after 90s mic pause, resumes on unpause or move (sending move via R1 flush), and honors inactivity timeout', async () => {
    const h = createHarness({ micPauseSuspendMs: 90_000 });
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 5 });
    h.emitServer({
      sessionResumptionUpdate: { resumable: true, newHandle: 'pause-handle-1' },
    });

    h.client.setMicMuted(true);
    expect(h.session.sendRealtimeInput).toHaveBeenCalledWith({ audioStreamEnd: true });

    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.isSuspendedForMicPause()).toBe(true);
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
    expect(h.client.getStatus()).toBe('connected');

    // User plays a move while suspended -> resumes via Session Resumption AND delivers the move!
    h.client.sendBoardUpdate(makeBriefing('Nutzerzug: 2. Lc4'), { promptTutor: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.connectSession).toHaveBeenCalledTimes(2);
    expect(h.getLastConnectRequest()?.config.sessionResumption).toEqual({
      handle: 'pause-handle-1',
    });
    expect(h.client.getStatus()).toBe('connected');
    expect(h.client.isSuspendedForMicPause()).toBe(false);
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nNutzerzug: 2. Lc4' }] }],
      turnComplete: true,
    });

    // Stay inactive past the 5-minute inactivity limit -> auto-disconnects
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(5);
  });

  it('auto-disconnects cleanly after inactivity timeout (single-sourced N7 notice) and resets on activity', async () => {
    const h = createHarness({ attachInactivityCallback: true });
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 2 });

    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    h.client.sendBoardUpdate(makeBriefing('2. Sf3'));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(2);
    expect(h.errors.filter((e) => e !== null)).toHaveLength(0);

    const h2 = createHarness({ attachInactivityCallback: false });
    await h2.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h2.client.getStatus()).toBe('disconnected');
    expect(h2.errors.at(-1)).toContain('Inaktivität');
  });

  it('disables inactivity auto-disconnect when inactivityMinutes is 0', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 0 });

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.client.getStatus()).toBe('connected');
    expect(h.onInactivityDisconnect).not.toHaveBeenCalled();
  });

  it('S2: reconnects via Session Resumption if server closes with 1000 or 1001 during GoAway grace window', async () => {
    for (const closeCode of [1000, 1001]) {
      const h = createHarness();
      await h.client.connect(VALID_SETTINGS);
      h.emitServer({
        sessionResumptionUpdate: { resumable: true, newHandle: `resume-s2-${closeCode}` },
      });

      // Tutor is mid-sentence and user plays a move
      h.emitServer({
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/pcm;rate=24000',
                  data: int16ToBase64(new Int16Array([100, 200])),
                },
              },
            ],
          },
        },
      });
      h.client.sendBoardUpdate(makeBriefing('Nutzerzug: 2. Sf3'), { promptTutor: true });

      // GoAway arrives while tutor is speaking -> client enters grace wait (pendingGoAwayReconnect = true)
      h.emitServer({ goAway: { timeLeft: '30s' } });
      await Promise.resolve();
      expect(h.connectSession).toHaveBeenCalledTimes(1);
      expect(h.client.getStatus()).toBe('connected');

      // Server closes early with normal/going-away code (1000 / 1001) during the wait
      h.getServerCallbacks()?.onclose?.({
        code: closeCode,
        reason: closeCode === 1000 ? 'Normal closure' : 'Going away',
      } as CloseEvent);
      await Promise.resolve();
      await Promise.resolve();

      // Must seamlessly reconnect with Session Resumption instead of dropping silently!
      expect(h.capture.stop).not.toHaveBeenCalled();
      expect(h.playback.close).not.toHaveBeenCalled();
      expect(h.connectSession).toHaveBeenCalledTimes(2);
      expect(h.getLastConnectRequest()?.config.sessionResumption).toEqual({
        handle: `resume-s2-${closeCode}`,
      });
      expect(h.client.getStatus()).toBe('connected');
      // Board briefing is re-synced immediately; once remaining buffered audio drains, deferred prompt fires!
      expect(h.session.sendClientContent).toHaveBeenCalledWith({
        turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nNutzerzug: 2. Sf3' }] }],
        turnComplete: false,
      });
      h.playback.finishPlayback();
      expect(h.session.sendClientContent).toHaveBeenCalledWith({
        turnComplete: true,
      });
    }
  });

  it('does not retry on fatal API key error (1008) after setup and surfaces accurate German message', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);

    h.getServerCallbacks()?.onclose?.({
      code: 1008,
      reason: 'API key not valid',
    } as CloseEvent);

    expect(h.client.getStatus()).toBe('error');
    expect(h.connectSession).toHaveBeenCalledTimes(1);
    expect(h.errors.at(-1)).toContain('API-Key ungültig');
  });
});
