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
  type AudioCaptureLike,
  type AudioPlaybackLike,
  type LiveConnectRequest,
  type LiveSessionHandle,
} from '../geminiLiveClient';
import { int16ToBase64 } from '../pcmUtils';

function makeBriefing(summaryText = 'Zug 1. e4 | Italienische Partie | Stockfish +0.3'): PositionBriefing {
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

function createHarness(options?: {
  toolExecutor?: ToolExecutor;
  thinkingLevel?: ThinkingLevel;
}) {
  let captureCallbacks: AudioCaptureCallbacks | null = null;
  let serverCallbacks: LiveCallbacks | null = null;
  let lastConnectRequest: LiveConnectRequest | null = null;

  const session: LiveSessionHandle = {
    sendRealtimeInput: vi.fn(),
    sendClientContent: vi.fn(),
    sendToolResponse: vi.fn(),
    close: vi.fn(),
  };

  let micMuted = false;
  let micRunning = false;
  const capture: AudioCaptureLike = {
    start: vi.fn(async (initialMuted = false) => {
      micMuted = initialMuted;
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

  let tutorMuted = false;
  let tutorSpeaking = false;
  const playback: AudioPlaybackLike = {
    resume: vi.fn(async () => undefined),
    enqueueBase64Pcm: vi.fn(() => {
      if (!tutorMuted) {
        tutorSpeaking = true;
      }
    }),
    enqueuePcm: vi.fn(),
    flush: vi.fn(() => {
      tutorSpeaking = false;
    }),
    setMuted: vi.fn((muted: boolean) => {
      tutorMuted = muted;
      if (muted) {
        tutorSpeaking = false;
      }
    }),
    isMuted: () => tutorMuted,
    isSpeaking: () => tutorSpeaking,
    close: vi.fn(async () => {
      tutorSpeaking = false;
    }),
  };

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

  const client = new GeminiLiveClient({
    toolExecutor,
    thinkingLevel: options?.thinkingLevel,
    callbacks: {
      onStatusChange: (s) => statusChanges.push(s),
      onError: (e) => errors.push(e),
      onInterrupted,
      onInactivityDisconnect,
      onToolResult,
    },
    connectSession: vi.fn(async (req: LiveConnectRequest) => {
      lastConnectRequest = req;
      serverCallbacks = req.callbacks;
      req.callbacks.onopen?.();
      return session;
    }),
    createAudioCapture: (cb) => {
      captureCallbacks = cb;
      return capture;
    },
    createAudioPlayback: () => playback,
  });

  const emitServer = (msg: Partial<LiveServerMessage>) => {
    serverCallbacks?.onmessage(msg as LiveServerMessage);
  };

  const emitMic = (pcm: Int16Array, rms: number) => {
    captureCallbacks?.onPcmChunk(pcm, int16ToBase64(pcm), rms);
  };

  return {
    client,
    session,
    capture,
    playback,
    toolExecutor,
    statusChanges,
    errors,
    onInterrupted,
    onInactivityDisconnect,
    onToolResult,
    emitServer,
    emitMic,
    getLastConnectRequest: () => lastConnectRequest,
    getServerCallbacks: () => serverCallbacks,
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

  it('configures Live setup properly for gemini-4-live MINIMAL/LOW thinking and custom non-thinking models', async () => {
    const h = createHarness();

    // Default gemini-4-live with MINIMAL thinking + NON_BLOCKING board tools
    await h.client.connect(VALID_SETTINGS);
    const req1 = h.getLastConnectRequest();
    expect(req1?.model).toBe('gemini-4-live');
    expect(req1?.config.responseModalities).toEqual([Modality.AUDIO]);
    expect(req1?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Aoede');
    expect(req1?.config.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.MINIMAL);
    const decls1 = (req1?.config.tools as Array<{ functionDeclarations?: Array<{ behavior?: Behavior }> }>)?.[0]
      ?.functionDeclarations;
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
    expect(req2?.model).toBe('gemini-4-live');
    expect(req2?.config.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.LOW);
    expect(req2?.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe('Puck');
    const decls2 = (req2?.config.tools as Array<{ functionDeclarations?: Array<{ behavior?: Behavior }> }>)?.[0]
      ?.functionDeclarations;
    expect(decls2?.every((d) => d.behavior === Behavior.NON_BLOCKING)).toBe(true);

    // Custom model without thinking support omits thinkingConfig
    await h.client.connect({ ...VALID_SETTINGS, model: 'custom-audio-preview' });
    const req3 = h.getLastConnectRequest();
    expect(req3?.config.thinkingConfig).toBeUndefined();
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

  it('dispatches valid board tool calls with SILENT scheduling and forwards guardrail errors with WHEN_IDLE', async () => {
    const toolExecutor: ToolExecutor = vi.fn(async (name, args) => {
      if (name === 'highlight_squares') {
        return {
          ok: true,
          tool: 'highlight_squares',
          message: 'Felder e4, d5 markiert',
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

    // Valid tool call
    h.emitServer({
      toolCall: {
        functionCalls: [
          { id: 'call-1', name: 'highlight_squares', args: { squares: ['e4', 'd5'], color: 'green' } },
        ],
      },
    });
    // Flush async toolExecutor promise without advancing the 10-minute inactivity timer
    await Promise.resolve();
    await Promise.resolve();

    expect(toolExecutor).toHaveBeenCalledWith('highlight_squares', {
      squares: ['e4', 'd5'],
      color: 'green',
    });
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

    // Guardrail rejects illegal move -> forwarded with WHEN_IDLE so model self-corrects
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
    expect(h.onToolResult).toHaveBeenCalledTimes(2);
  });

  it('catches unknown tools and executor exceptions gracefully and respects toolCallCancellation', async () => {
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

    // Unknown tool & throwing tool -> both safely answered without scheduling (LOW thinking)
    h.emitServer({
      toolCall: {
        functionCalls: [
          { id: 'bad-1', name: 'hack_board', args: {} },
          { id: 'throw-1', name: 'draw_arrows', args: {} },
          { id: 'cancel-1', name: 'clear_annotations', args: {} },
        ],
      },
    });

    // Cancel pending tool call before it resolves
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

    // On gemini-4-live with LOW thinking, scheduling must be omitted
    for (const c of calls) {
      expect(c[0].functionResponses[0].scheduling).toBeUndefined();
      expect(c[0].functionResponses[0].response.ok).toBe(false);
    }
  });

  it('queues initial board briefing until setupComplete and sends silent Board->Tutor updates', async () => {
    const h = createHarness();
    const initial = makeBriefing('Ausgangsstellung');

    await h.client.connect(VALID_SETTINGS, { initialBriefing: initial });
    expect(h.session.sendClientContent).not.toHaveBeenCalled();

    // Once setupComplete arrives, queued briefing is sent silently (turnComplete: false)
    h.emitServer({ setupComplete: {} });
    expect(h.session.sendClientContent).toHaveBeenCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\nAusgangsstellung' }] }],
      turnComplete: false,
    });

    // Subsequent update with promptTutor: true
    h.client.sendBoardUpdate(makeBriefing('1. e4 e5'), { promptTutor: true });
    expect(h.session.sendClientContent).toHaveBeenLastCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE]\n1. e4 e5' }] }],
      turnComplete: true,
    });

    // Does not duplicate prefix when summaryText already starts with `[BRETT-UPDATE | ...]`
    h.client.sendBoardUpdate(makeBriefing('[BRETT-UPDATE | Einsteiger]\nZug: 1. e4'));
    expect(h.session.sendClientContent).toHaveBeenLastCalledWith({
      turns: [{ role: 'user', parts: [{ text: '[BRETT-UPDATE | Einsteiger]\nZug: 1. e4' }] }],
      turnComplete: false,
    });
  });

  it('auto-disconnects cleanly after configured inactivity timeout and resets on activity', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 2 });
    h.emitServer({ setupComplete: {} });

    // Advance 90 seconds -> still connected
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    // Board activity resets the 2-minute timer
    h.client.sendBoardUpdate(makeBriefing('2. Sf3'));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.client.getStatus()).toBe('connected');

    // Advance another 30s -> hits 2 minutes since last activity -> auto-disconnects
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.client.getStatus()).toBe('disconnected');
    expect(h.session.close).toHaveBeenCalledTimes(1);
    expect(h.capture.stop).toHaveBeenCalledTimes(1);
    expect(h.onInactivityDisconnect).toHaveBeenCalledWith(2);
    expect(h.errors.at(-1)).toContain('Inaktivität');
  });

  it('disables inactivity auto-disconnect when inactivityMinutes is 0', async () => {
    const h = createHarness();
    await h.client.connect({ ...VALID_SETTINGS, inactivityMinutes: 0 });
    h.emitServer({ setupComplete: {} });

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.client.getStatus()).toBe('connected');
    expect(h.onInactivityDisconnect).not.toHaveBeenCalled();
  });

  it('maps abnormal WebSocket close codes to helpful German error messages', async () => {
    const h = createHarness();
    await h.client.connect(VALID_SETTINGS);

    h.getServerCallbacks()?.onclose?.({
      code: 1008,
      reason: 'API key not valid',
    } as CloseEvent);

    expect(h.client.getStatus()).toBe('error');
    expect(h.errors.at(-1)).toContain('API-Key ungültig');
  });
});
