import {
  Behavior,
  FunctionResponseScheduling,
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

function createHarness(options?: {
  toolExecutor?: ToolExecutor;
  thinkingLevel?: ThinkingLevel;
  attachInactivityCallback?: boolean;
  micPauseSuspendMs?: number;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
}) {
  let captureCallbacks: AudioCaptureCallbacks | null = null;
  const connectRequests: LiveConnectRequest[] = [];
  const sessions: LiveSessionHandle[] = [];
  const serverCallbacksList: LiveCallbacks[] = [];

  const capture = makeMockCapture();
  let playback!: ReturnType<typeof makeMockPlayback>;

  const toolExecutor =
    options?.toolExecutor ??
    vi.fn(async (tool, _args): Promise<ToolExecutionResult> => ({
      ok: true,
      tool,
      message: `${tool} angewendet`,
    }));

  const statusChanges: string[] = [];
  const errors: Array<string | null> = [];
  const onInterrupted = vi.fn();
  const onInactivityDisconnect = vi.fn();
  const onToolResult = vi.fn();

  const connectSession = vi.fn(async (req: LiveConnectRequest) => {
    const s = makeMockSession();
    connectRequests.push(req);
    sessions.push(s);
    serverCallbacksList.push(req.callbacks);
    req.callbacks.onopen?.();
    return s;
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
      reason: 'models/foo is not found for API version v1beta, or is not supported for bidiGenerateContent.',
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

    // Default gemini-4-live with MINIMAL thinking + NON_BLOCKING + sessionResumption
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

    // gemini-4-live with LOW thinking via settings.thinkingLevel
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
      return session2;
    });

    const client = new GeminiLiveClient({
      toolExecutor: vi.fn(async (tool) => ({ ok: true, tool, message: 'ok' })),
      connectSession,
      createAudioCapture: () => captures[captureIdx++],
      createAudioPlayback: () => playbacks[playbackIdx++],
    });

    // Start connect #1 (stalls on getUserMedia/capture.start)
    const connect1Promise = client.connect(VALID_SETTINGS);
    await Promise.resolve();
    await Promise.resolve();

    // Cancel #1 and immediately start #2
    await client.disconnect();
    const connect2Promise = client.connect(VALID_SETTINGS);
    await connect2Promise;

    expect(client.getStatus()).toBe('connected');
    expect(capture2.stop).not.toHaveBeenCalled();
    expect(playback2.close).not.toHaveBeenCalled();

    // Now stale connect #1's capture resolves -> must NOT stop capture2 or close playback2!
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
    h.emitServer({ setupComplete: {} });

    const micPcm = new Int16Array([500, -500, 1000, -1000]);
    h.emitMic(micPcm, 0.08);

    expect(h.session.sendRealtimeInput).toHaveBeenCalledWith({
      audio: {
        data: int16ToBase64(micPcm),
        mimeType: 'audio/pcm;rate=16000',
      },
    });

    // Server sends audio chunk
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

    // Server sends barge-in interruption -> immediately flushes audio queue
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
    h.emitServer({ setupComplete: {} });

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

    // demonstrate_line forwards durationMs in tool response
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

    // Guardrail rejects illegal move -> forwarded with WHEN_IDLE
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
    h.emitServer({ setupComplete: {} });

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

  it('M1: preserves board briefings and skillLevel updates made while connecting and flushes on setupComplete', async () => {
    const h = createHarness();
    const initial = makeBriefing('Ausgangsstellung');

    await h.client.connect(VALID_SETTINGS, { initialBriefing: initial });
    expect(h.session.sendClientContent).not.toHaveBeenCalled();

    // User plays 1. e4 and switches to advanced BEFORE setupComplete arrives
    h.client.sendBoardUpdate(makeBriefing('[BRETT-UPDATE | Fortgeschritten]\nNutzerzug: 1. e4'), {
      promptTutor: true,
    });
    h.client.sendSkillLevelUpdate('advanced');

    // Now setupComplete arrives -> both skillLevel (via sendContextUpdate) and latest briefing flush
    h.emitServer({ setupComplete: {} });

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

  it('H5: defers promptTutor turnComplete while tutor is speaking until tutor finishes its turn', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);
    h.emitServer({ setupComplete: {} });

    // Tutor starts speaking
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

    // User plays a move while tutor is still speaking -> context goes silently first
    h.client.sendBoardUpdate(makeBriefing('Nutzerzug: 2. Sf3'), { promptTutor: true });
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nNutzerzug: 2. Sf3' }] }],
      turnComplete: false,
    });

    // Server signals turnComplete, then audio finishes playing -> deferred turnComplete: true fires
    h.emitServer({ serverContent: { turnComplete: true } });
    expect(h.session.sendClientContent).toHaveBeenCalledTimes(1); // still playing audio

    h.playback.finishPlayback();
    expect(h.session.sendClientContent).toHaveBeenLastCalledWith({ turnComplete: true });
  });

  it('H4: reconnects seamlessly on goAway using Session Resumption handle while keeping mic & playback alive', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);
    h.emitServer({ setupComplete: {} });
    h.client.sendBoardUpdate(makeBriefing('1. e4 e5'));

    // Server sends a resumable handle
    h.emitServer({
      sessionResumptionUpdate: {
        resumable: true,
        newHandle: 'resume-handle-xyz',
      },
    });
    expect(h.client.getResumptionHandle()).toBe('resume-handle-xyz');

    // Server sends goAway -> proactive reconnect without stopping mic/playback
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

    // New socket finishes setup -> status back to connected and latest board briefing re-sent
    h.emitServer({ setupComplete: {} });
    expect(h.client.getStatus()).toBe('connected');
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\n1. e4 e5' }] }],
      turnComplete: false,
    });
  });

  it('H4: retries transient close with backoff and aborts immediately on disconnect()', async () => {
    const h = createHarness({ maxReconnectAttempts: 2, reconnectBaseDelayMs: 200 });
    await h.client.connect(VALID_SETTINGS);
    h.emitServer({ setupComplete: {} });

    // Unexpected transient drop (1006)
    h.getServerCallbacks()?.onclose?.({ code: 1006, reason: '' } as CloseEvent);
    expect(h.client.getStatus()).toBe('reconnecting');
    expect(h.capture.stop).not.toHaveBeenCalled();

    // User clicks "Beenden" during reconnect backoff -> aborts cleanly
    await h.client.disconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.connectSession).toHaveBeenCalledTimes(1);
    expect(h.capture.stop).toHaveBeenCalledTimes(1);
  });

  it('H3: suspends WebSocket cleanly after 90s mic pause, resumes via Session Resumption on unpause, and honors inactivity timeout', async () => {
    const h = createHarness({ micPauseSuspendMs: 90_000 });
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 5 });
    h.emitServer({ setupComplete: {} });
    h.emitServer({
      sessionResumptionUpdate: { resumable: true, newHandle: 'pause-handle-1' },
    });

    // User pauses mic for thinking break
    h.client.setMicMuted(true);
    expect(h.session.sendRealtimeInput).toHaveBeenCalledWith({ audioStreamEnd: true });

    // After 90s of pause, WS closes cleanly at zero API cost while session stays logically connected
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.isSuspendedForMicPause()).toBe(true);
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
    expect(h.client.getStatus()).toBe('connected');

    // User unpauses -> automatically resumes via Session Resumption handle
    h.client.setMicMuted(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(h.connectSession).toHaveBeenCalledTimes(2);
    expect(h.getLastConnectRequest()?.config.sessionResumption).toEqual({
      handle: 'pause-handle-1',
    });
    h.emitServer({ setupComplete: {} });
    expect(h.client.getStatus()).toBe('connected');
    expect(h.client.isSuspendedForMicPause()).toBe(false);

    // Pause again and stay inactive past the 5-minute inactivity limit -> auto-disconnects
    h.client.setMicMuted(true);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.isSuspendedForMicPause()).toBe(true);

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(5);
  });

  it('auto-disconnects cleanly after inactivity timeout (single-sourced N7 notice) and resets on activity', async () => {
    // With onInactivityDisconnect attached -> onError is NOT duplicated
    const h = createHarness({ attachInactivityCallback: true });
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 2 });
    h.emitServer({ setupComplete: {} });

    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    h.client.sendBoardUpdate(makeBriefing('2. Sf3'));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(2);
    expect(h.errors.filter((e) => e !== null)).toHaveLength(0);

    // Without onInactivityDisconnect -> falls back to onError
    const h2 = createHarness({ attachInactivityCallback: false });
    await h2.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 1 });
    h2.emitServer({ setupComplete: {} });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h2.client.getStatus()).toBe('disconnected');
    expect(h2.errors.at(-1)).toContain('Inaktivität');
  });

  it('disables inactivity auto-disconnect when inactivityMinutes is 0', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 0 });
    h.emitServer({ setupComplete: {} });

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.client.getStatus()).toBe('connected');
    expect(h.onInactivityDisconnect).not.toHaveBeenCalled();
  });

  it('does not retry on fatal API key error (1008) and surfaces accurate German message', async () => {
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
