import {
  FunctionResponseScheduling,
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  type FunctionCall,
  type FunctionResponse,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveSendClientContentParameters,
  type LiveSendRealtimeInputParameters,
  type LiveSendToolResponseParameters,
  type LiveServerMessage,
} from '@google/genai';
import type { PositionBriefing, SkillLevel } from '../types/chess';
import type { LiveConnectionStatus, LiveSettings, LiveThinkingLevel } from '../types/live';
import type { ToolExecutionResult, ToolExecutor } from '../types/tools';
import { AudioCapture, type AudioCaptureCallbacks, type AudioCaptureOptions } from './audioCapture';
import { AudioPlayback, type AudioPlaybackOptions } from './audioPlayback';
import {
  AUDIO_INPUT_MIME_TYPE,
  DEFAULT_INACTIVITY_MINUTES,
  DEFAULT_LIVE_MODEL,
  SPEECH_RMS_THRESHOLD,
  USER_SPEAKING_HOLD_MS,
  supportsNonBlockingTools,
  supportsThinkingLevel,
} from './constants';
import { buildSystemPrompt } from './systemPrompt';
import { buildLiveTools, isBoardToolName } from './toolDeclarations';

/** Minimal subset of `@google/genai`'s `Session` used by `GeminiLiveClient` (enables clean mocking). */
export interface LiveSessionHandle {
  sendRealtimeInput(params: LiveSendRealtimeInputParameters): void;
  sendClientContent(params: LiveSendClientContentParameters): void;
  sendToolResponse(params: LiveSendToolResponseParameters): void;
  close(): void;
}

export interface LiveConnectRequest {
  apiKey: string;
  model: string;
  config: LiveConnectConfig;
  callbacks: LiveCallbacks;
}

export type LiveConnectFn = (request: LiveConnectRequest) => Promise<LiveSessionHandle>;

export interface AudioCaptureLike {
  start(initialMuted?: boolean): Promise<void>;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  isRunning(): boolean;
  stop(): Promise<void>;
}

export interface AudioPlaybackLike {
  resume(): Promise<void>;
  enqueueBase64Pcm(base64: string): void;
  enqueuePcm(pcm: Int16Array): void;
  flush(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  isSpeaking(): boolean;
  close(): Promise<void>;
}

export interface GeminiLiveClientCallbacks {
  onStatusChange?: (status: LiveConnectionStatus) => void;
  onError?: (message: string | null) => void;
  onTutorSpeakingChange?: (speaking: boolean) => void;
  onUserSpeakingChange?: (speaking: boolean) => void;
  onMicLevel?: (level: number) => void;
  onActivity?: (timestampMs: number) => void;
  onInterrupted?: () => void;
  onToolResult?: (result: ToolExecutionResult) => void;
  onInactivityDisconnect?: (minutes: number) => void;
}

export interface GeminiLiveClientOptions {
  toolExecutor: ToolExecutor;
  callbacks?: GeminiLiveClientCallbacks;
  /** Default thinking level fallback if `settings.thinkingLevel` is omitted (default `ThinkingLevel.MINIMAL`) */
  thinkingLevel?: ThinkingLevel;
  /** Injectable Live API connector (defaults to `@google/genai` `GoogleGenAI.live.connect`) */
  connectSession?: LiveConnectFn;
  /** Injectable AudioCapture factory for tests */
  createAudioCapture?: (
    callbacks: AudioCaptureCallbacks,
    options?: AudioCaptureOptions,
  ) => AudioCaptureLike;
  /** Injectable AudioPlayback factory for tests */
  createAudioPlayback?: (options?: AudioPlaybackOptions) => AudioPlaybackLike;
  /** Optional clock override for deterministic tests */
  now?: () => number;
}

interface PendingBoardUpdate {
  briefing: PositionBriefing;
  promptTutor: boolean;
}

async function defaultConnectSession(request: LiveConnectRequest): Promise<LiveSessionHandle> {
  const ai = new GoogleGenAI({
    apiKey: request.apiKey,
    apiVersion: 'v1beta',
  });
  return ai.live.connect({
    model: request.model,
    config: request.config,
    callbacks: request.callbacks,
  });
}

function formatFallbackBriefing(briefing: PositionBriefing): string {
  const lines: string[] = [];
  if (briefing.lastMove) {
    lines.push(
      `Letzter Zug: ${briefing.lastMove.sanDe} (${briefing.lastMove.sanEn}), Halbzüge: ${briefing.ply}`,
    );
  } else {
    lines.push('Ausgangsstellung');
  }
  lines.push(`Am Zug: ${briefing.turn === 'w' ? 'Weiß' : 'Schwarz'}`);
  lines.push(`FEN: ${briefing.fen}`);
  if (briefing.opening) {
    lines.push(`Eröffnung: ${briefing.opening.nameDe} (${briefing.opening.eco})`);
  }
  if (briefing.stockfish) {
    const sf = briefing.stockfish;
    const evalText =
      sf.mate !== null
        ? `Matt in ${Math.abs(sf.mate)} für ${sf.mate > 0 ? 'Weiß' : 'Schwarz'}`
        : sf.scoreCp !== null
          ? `${(sf.scoreCp / 100).toFixed(2)}`
          : 'unbekannt';
    const topMoves = sf.bestMoves
      .slice(0, 3)
      .map((m) => `${m.sanDe} (${m.sanEn})`)
      .join(', ');
    lines.push(`Stockfish: ${evalText}${topMoves ? ` | Top-Züge: ${topMoves}` : ''}`);
    if (sf.blunderHint) {
      lines.push(`Hinweis: ${sf.blunderHint}`);
    }
  }
  if (briefing.traps.length > 0) {
    const trapSummary = briefing.traps
      .slice(0, 2)
      .map((t) => `${t.name}${t.triggerMoveDe ? ` (Auslöser: ${t.triggerMoveDe})` : ''}`)
      .join('; ');
    lines.push(`Bekannte Fallen: ${trapSummary}`);
  }
  return lines.join('\n');
}

function formatCloseReason(event: CloseEvent): string {
  const reason = event.reason?.trim() || '';
  const lower = reason.toLowerCase();

  if (
    event.code === 1008 ||
    lower.includes('api key') ||
    lower.includes('permission') ||
    lower.includes('unauthorized')
  ) {
    return 'API-Key ungültig oder fehlende Berechtigung für die Gemini Live API. Bitte API-Key in den Einstellungen prüfen.';
  }
  if (event.code === 1007 || lower.includes('model') || lower.includes('not found')) {
    return reason
      ? `Modell- oder Konfigurationsfehler: ${reason}`
      : 'Das gewählte Gemini-Live-Modell oder die Konfiguration wurde vom Server abgelehnt. Bitte Modell in den Einstellungen prüfen.';
  }
  if (lower.includes('quota') || lower.includes('resource_exhausted')) {
    return 'API-Kontingent erschöpft. Bitte Kontingent in Google AI Studio prüfen.';
  }
  if (reason) {
    return `Verbindung unerwartet getrennt (${event.code}): ${reason}`;
  }
  return `Verbindung unerwartet getrennt (Code ${event.code}).`;
}

/**
 * BYOK browser controller for Google Gemini Live API sessions.
 * Manages WebSocket setup, 16 kHz mic streaming, 24 kHz audio playback,
 * non-blocking board tool dispatch with chess.js guardrail responses,
 * instant barge-in flushing, silent board context briefings, and inactivity auto-disconnect.
 */
export class GeminiLiveClient {
  private readonly toolExecutor: ToolExecutor;
  private readonly callbacks: GeminiLiveClientCallbacks;
  private readonly defaultThinkingLevel: ThinkingLevel;
  private readonly connectSessionFn: LiveConnectFn;
  private readonly createAudioCaptureFn: (
    callbacks: AudioCaptureCallbacks,
    options?: AudioCaptureOptions,
  ) => AudioCaptureLike;
  private readonly createAudioPlaybackFn: (options?: AudioPlaybackOptions) => AudioPlaybackLike;
  private readonly nowFn: () => number;

  private session: LiveSessionHandle | null = null;
  private audioCapture: AudioCaptureLike | null = null;
  private audioPlayback: AudioPlaybackLike | null = null;

  private status: LiveConnectionStatus = 'disconnected';
  private activeModel = '';
  private activeThinkingLevel: ThinkingLevel = ThinkingLevel.MINIMAL;
  private inactivityMinutes = DEFAULT_INACTIVITY_MINUTES;
  private micMuted = false;
  private tutorMuted = false;
  private userSpeaking = false;
  private setupReady = false;
  private connectionId = 0;

  private pendingBoardUpdate: PendingBoardUpdate | null = null;
  private cancelledToolCallIds = new Set<string>();
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private userSpeakingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: GeminiLiveClientOptions) {
    this.toolExecutor = options.toolExecutor;
    this.callbacks = options.callbacks ?? {};
    this.defaultThinkingLevel = options.thinkingLevel ?? ThinkingLevel.MINIMAL;
    this.activeThinkingLevel = this.defaultThinkingLevel;
    this.connectSessionFn = options.connectSession ?? defaultConnectSession;
    this.createAudioCaptureFn =
      options.createAudioCapture ?? ((cb, opt) => new AudioCapture(cb, opt));
    this.createAudioPlaybackFn = options.createAudioPlayback ?? ((opt) => new AudioPlayback(opt));
    this.nowFn = options.now ?? (() => Date.now());
  }

  getStatus(): LiveConnectionStatus {
    return this.status;
  }

  isConnected(): boolean {
    return this.status === 'connected' && this.session !== null;
  }

  async connect(
    settings: LiveSettings,
    options?: { initialBriefing?: PositionBriefing | null },
  ): Promise<void> {
    const apiKey = settings.apiKey.trim();
    if (!apiKey) {
      const msg = 'Bitte zuerst einen Gemini API-Key in den Einstellungen hinterlegen.';
      this.callbacks.onError?.(msg);
      this.setStatus('error');
      return;
    }

    // Tear down any previous session cleanly before starting a new one
    await this.disconnect();

    const myConnectionId = ++this.connectionId;
    this.activeModel = settings.model.trim() || DEFAULT_LIVE_MODEL;
    this.activeThinkingLevel = this.resolveThinkingLevel(settings.thinkingLevel);
    this.inactivityMinutes =
      typeof settings.inactivityMinutes === 'number' && Number.isFinite(settings.inactivityMinutes)
        ? Math.max(0, settings.inactivityMinutes)
        : DEFAULT_INACTIVITY_MINUTES;
    this.setupReady = false;
    this.cancelledToolCallIds.clear();
    this.pendingBoardUpdate = options?.initialBriefing
      ? { briefing: options.initialBriefing, promptTutor: false }
      : null;

    this.callbacks.onError?.(null);
    this.setStatus('connecting');

    // Initialize audio playback within user click gesture so Safari/Chrome unlock AudioContext
    const playback = this.createAudioPlaybackFn({
      onSpeakingChange: (speaking) => {
        if (this.connectionId === myConnectionId) {
          this.callbacks.onTutorSpeakingChange?.(speaking);
        }
      },
    });
    playback.setMuted(this.tutorMuted);
    this.audioPlayback = playback;

    const capture = this.createAudioCaptureFn({
      onPcmChunk: (_pcm, base64, rms) => {
        if (this.connectionId !== myConnectionId) {
          return;
        }
        this.handleMicChunk(base64, rms);
      },
      onLevel: (rms) => {
        if (this.connectionId === myConnectionId) {
          this.callbacks.onMicLevel?.(rms);
        }
      },
      onError: (err) => {
        if (this.connectionId === myConnectionId) {
          this.callbacks.onError?.(err.message);
        }
      },
    });
    this.audioCapture = capture;

    try {
      await playback.resume();
      await capture.start(this.micMuted);

      if (this.connectionId !== myConnectionId) {
        await this.cleanupResources();
        return;
      }

      const config = this.buildConnectConfig(settings);

      const session = await this.connectSessionFn({
        apiKey,
        model: this.activeModel,
        config,
        callbacks: {
          onopen: () => {
            if (this.connectionId !== myConnectionId) {
              return;
            }
            this.setStatus('connected');
            this.recordActivity();
          },
          onmessage: (message: LiveServerMessage) => {
            if (this.connectionId !== myConnectionId) {
              return;
            }
            this.handleServerMessage(message, myConnectionId);
          },
          onerror: (event: ErrorEvent) => {
            if (this.connectionId !== myConnectionId) {
              return;
            }
            const detail =
              event?.message ||
              (event?.error instanceof Error ? event.error.message : '') ||
              'Verbindungsfehler zur Gemini Live API.';
            this.callbacks.onError?.(detail);
            this.setStatus('error');
          },
          onclose: (event: CloseEvent) => {
            if (this.connectionId !== myConnectionId) {
              return;
            }
            const wasActive = this.status === 'connected' || this.status === 'connecting';
            const isNormalClose = event.code === 1000 || event.code === 1001;
            this.session = null;
            this.setupReady = false;
            void this.cleanupResources();

            if (wasActive && !isNormalClose) {
              this.callbacks.onError?.(formatCloseReason(event));
              this.setStatus('error');
            } else {
              this.setStatus('disconnected');
            }
          },
        },
      });

      if (this.connectionId !== myConnectionId) {
        try {
          session.close();
        } catch {
          // Ignore stale session close error
        }
        await this.cleanupResources();
        return;
      }

      this.session = session;
      if (this.status === 'connecting') {
        this.setStatus('connected');
        this.recordActivity();
      }
    } catch (err) {
      if (this.connectionId !== myConnectionId) {
        return;
      }
      await this.cleanupResources();
      const message =
        err instanceof Error
          ? err.message
          : 'Verbindung zur Gemini Live API konnte nicht hergestellt werden.';
      this.callbacks.onError?.(message);
      this.setStatus('error');
    }
  }

  /**
   * Sends a silent (or prompting) board context briefing to the active Gemini Live session.
   */
  sendBoardUpdate(briefing: PositionBriefing, options?: { promptTutor?: boolean }): void {
    const promptTutor = Boolean(options?.promptTutor);

    if (!this.session || !this.setupReady) {
      if (this.status === 'connecting' || this.status === 'connected') {
        this.pendingBoardUpdate = { briefing, promptTutor };
      }
      return;
    }

    const body = briefing.summaryText?.trim() || formatFallbackBriefing(briefing);
    const text = body.startsWith('[BRETT-UPDATE') ? body : `[BRETT-UPDATE]\n${body}`;

    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [{ text }],
          },
        ],
        turnComplete: promptTutor,
      });
      this.recordActivity();
    } catch (err) {
      this.callbacks.onError?.(
        err instanceof Error ? err.message : 'Brett-Update konnte nicht gesendet werden.',
      );
    }
  }

  /**
   * Informs a live session silently when the user toggles Einsteiger / Fortgeschritten mid-session.
   */
  sendSkillLevelUpdate(skillLevel: SkillLevel): void {
    if (!this.session || !this.setupReady) {
      return;
    }
    const text =
      skillLevel === 'advanced'
        ? '[NIVEAU-WECHSEL] Der Lernende hat auf „Fortgeschritten“ gewechselt. Erkläre ab jetzt konkreter mit Plänen, Varianten und Praxis-Statistiken (weiterhin kurz, 2–4 Sätze, immer visuell am Brett).'
        : '[NIVEAU-WECHSEL] Der Lernende hat auf „Einsteiger“ gewechselt. Erkläre ab jetzt besonders einfach, alltagssprachlich, ohne Stockfish-Zahlen und mit sehr deutlichem Markieren am Brett.';

    try {
      this.session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: false,
      });
      this.recordActivity();
    } catch {
      // Non-fatal
    }
  }

  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    this.audioCapture?.setMuted(muted);
    if (muted) {
      this.setUserSpeaking(false);
      this.callbacks.onMicLevel?.(0);
      if (this.session && this.status === 'connected') {
        try {
          this.session.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // Ignore if socket already closing
        }
      }
    }
  }

  setTutorMuted(muted: boolean): void {
    this.tutorMuted = muted;
    this.audioPlayback?.setMuted(muted);
  }

  /**
   * Immediately flushes/stops ongoing tutor speech playback.
   */
  interruptTutor(): void {
    this.audioPlayback?.flush();
  }

  /**
   * Dynamically updates the inactivity timeout (in minutes, 0 disables).
   */
  setInactivityMinutes(minutes: number): void {
    this.inactivityMinutes = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
    if (this.status === 'connected') {
      this.resetInactivityTimer();
    }
  }

  async disconnect(): Promise<void> {
    this.connectionId++;
    this.setupReady = false;
    this.pendingBoardUpdate = null;
    this.cancelledToolCallIds.clear();

    const activeSession = this.session;
    this.session = null;
    if (activeSession) {
      try {
        activeSession.close();
      } catch {
        // Ignore close errors
      }
    }

    await this.cleanupResources();
    this.setStatus('disconnected');
  }

  private buildConnectConfig(settings: LiveSettings): LiveConnectConfig {
    const model = this.activeModel;
    const config: LiveConnectConfig = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: settings.voice || 'Aoede',
          },
        },
      },
      systemInstruction: {
        parts: [{ text: buildSystemPrompt(settings.skillLevel) }],
      },
      tools: buildLiveTools({ nonBlocking: supportsNonBlockingTools(model) }),
      contextWindowCompression: {
        slidingWindow: {},
      },
    };

    if (supportsThinkingLevel(model)) {
      config.thinkingConfig = {
        thinkingLevel: this.activeThinkingLevel,
      };
    }

    return config;
  }

  private resolveThinkingLevel(level?: LiveThinkingLevel): ThinkingLevel {
    if (level === 'LOW') {
      return ThinkingLevel.LOW;
    }
    if (level === 'MINIMAL') {
      return ThinkingLevel.MINIMAL;
    }
    return this.defaultThinkingLevel;
  }

  /**
   * Gemini 4 Live supports `Behavior.NON_BLOCKING` for both MINIMAL and LOW thinking levels,
   * but `FunctionResponse.scheduling` (`SILENT` / `WHEN_IDLE`) is only accepted when thinking
   * is MINIMAL (or unspecified) and must be omitted for LOW/MEDIUM/HIGH background reasoning.
   */
  private shouldUseResponseScheduling(): boolean {
    if (!supportsNonBlockingTools(this.activeModel)) {
      return false;
    }
    if (supportsThinkingLevel(this.activeModel)) {
      return (
        this.activeThinkingLevel === ThinkingLevel.MINIMAL ||
        this.activeThinkingLevel === ThinkingLevel.THINKING_LEVEL_UNSPECIFIED
      );
    }
    return true;
  }

  private handleMicChunk(base64: string, rms: number): void {
    if (rms >= SPEECH_RMS_THRESHOLD) {
      this.setUserSpeaking(true);
      this.recordActivity();
      if (this.userSpeakingTimer) {
        clearTimeout(this.userSpeakingTimer);
      }
      this.userSpeakingTimer = setTimeout(() => {
        this.userSpeakingTimer = null;
        this.setUserSpeaking(false);
      }, USER_SPEAKING_HOLD_MS);
    }

    if (!this.session || this.status !== 'connected') {
      return;
    }

    try {
      this.session.sendRealtimeInput({
        audio: {
          data: base64,
          mimeType: AUDIO_INPUT_MIME_TYPE,
        },
      });
    } catch {
      // Socket may be closing; onclose/onerror handles state transition
    }
  }

  private handleServerMessage(message: LiveServerMessage, myConnectionId: number): void {
    if (message.setupComplete) {
      this.setupReady = true;
      this.recordActivity();
      if (this.pendingBoardUpdate) {
        const queued = this.pendingBoardUpdate;
        this.pendingBoardUpdate = null;
        this.sendBoardUpdate(queued.briefing, { promptTutor: queued.promptTutor });
      }
    }

    if (message.toolCallCancellation?.ids) {
      for (const id of message.toolCallCancellation.ids) {
        this.cancelledToolCallIds.add(id);
      }
    }

    const serverContent = message.serverContent;
    if (serverContent?.interrupted) {
      this.audioPlayback?.flush();
      this.callbacks.onInterrupted?.();
      this.recordActivity();
    }

    const modelParts = serverContent?.modelTurn?.parts ?? [];
    const inlineFunctionCalls: FunctionCall[] = [];

    for (const part of modelParts) {
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType?.toLowerCase() ?? 'audio/pcm';
        if (mime.startsWith('audio/')) {
          this.audioPlayback?.enqueueBase64Pcm(part.inlineData.data);
          this.recordActivity();
        }
      }
      if (part.functionCall) {
        inlineFunctionCalls.push(part.functionCall);
      }
    }

    // Collect function calls from top-level `toolCall` and (if present) inline `modelTurn.parts`
    const allCalls: FunctionCall[] = [];
    const seenIds = new Set<string>();
    for (const call of [...(message.toolCall?.functionCalls ?? []), ...inlineFunctionCalls]) {
      const dedupeKey = call.id ?? `${call.name}:${JSON.stringify(call.args ?? {})}`;
      if (!seenIds.has(dedupeKey)) {
        seenIds.add(dedupeKey);
        allCalls.push(call);
      }
    }

    if (allCalls.length > 0) {
      this.recordActivity();
      for (const call of allCalls) {
        void this.dispatchToolCall(call, myConnectionId);
      }
    }

    if (message.goAway) {
      this.callbacks.onError?.(
        'Der Gemini-Server beendet diese Sitzung in Kürze. Bitte starte das Gespräch bei Bedarf neu.',
      );
    }
  }

  private async dispatchToolCall(call: FunctionCall, myConnectionId: number): Promise<void> {
    const callName = call.name ?? '';
    const callId = call.id;
    const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<
      string,
      unknown
    >;

    let result: ToolExecutionResult;
    if (!isBoardToolName(callName)) {
      result = {
        ok: false,
        tool: 'clear_annotations',
        message: `Unbekanntes Werkzeug "${callName}". Erlaubt sind: highlight_squares, draw_arrows, demonstrate_line, play_move, clear_annotations.`,
      };
    } else {
      try {
        result = await this.toolExecutor(callName, args);
      } catch (err) {
        result = {
          ok: false,
          tool: callName,
          message:
            err instanceof Error
              ? `Werkzeugfehler bei ${callName}: ${err.message}`
              : `Werkzeugfehler bei ${callName}.`,
        };
      }
    }

    if (this.connectionId !== myConnectionId) {
      return;
    }

    if (callId && this.cancelledToolCallIds.has(callId)) {
      this.cancelledToolCallIds.delete(callId);
      return;
    }

    if (isBoardToolName(callName)) {
      this.callbacks.onToolResult?.(result);
    }

    if (!this.session) {
      return;
    }

    const responsePayload: Record<string, unknown> = {
      ok: result.ok,
      message: result.message,
    };
    if (result.playedMove) {
      responsePayload.playedMoveDe = result.playedMove.sanDe;
      responsePayload.playedMoveEn = result.playedMove.sanEn;
      responsePayload.fen = result.playedMove.fen;
    }
    if (result.demonstration) {
      responsePayload.demonstratedMovesDe = result.demonstration.movesDe;
      responsePayload.returnToCurrent = result.demonstration.returnToCurrent;
    }

    const fnResponse: FunctionResponse = {
      id: callId,
      name: callName,
      response: responsePayload,
    };

    if (this.shouldUseResponseScheduling()) {
      fnResponse.scheduling = result.ok
        ? FunctionResponseScheduling.SILENT
        : FunctionResponseScheduling.WHEN_IDLE;
    }

    try {
      this.session.sendToolResponse({
        functionResponses: [fnResponse],
      });
    } catch {
      // Socket may already be closing
    }
  }

  private recordActivity(): void {
    const ts = this.nowFn();
    this.callbacks.onActivity?.(ts);
    this.resetInactivityTimer();
  }

  private resetInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    if (this.inactivityMinutes <= 0 || this.status !== 'connected') {
      return;
    }

    const timeoutMs = this.inactivityMinutes * 60_000;
    const minutes = this.inactivityMinutes;
    this.inactivityTimer = setTimeout(() => {
      this.inactivityTimer = null;
      void this.handleInactivityTimeout(minutes);
    }, timeoutMs);
  }

  private async handleInactivityTimeout(minutes: number): Promise<void> {
    if (this.status !== 'connected') {
      return;
    }
    await this.disconnect();
    this.callbacks.onError?.(
      `Gespräch nach ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} Inaktivität automatisch getrennt.`,
    );
    this.callbacks.onInactivityDisconnect?.(minutes);
  }

  private async cleanupResources(): Promise<void> {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    if (this.userSpeakingTimer) {
      clearTimeout(this.userSpeakingTimer);
      this.userSpeakingTimer = null;
    }

    this.setUserSpeaking(false);
    this.callbacks.onTutorSpeakingChange?.(false);
    this.callbacks.onMicLevel?.(0);

    const capture = this.audioCapture;
    this.audioCapture = null;
    if (capture) {
      await capture.stop();
    }

    const playback = this.audioPlayback;
    this.audioPlayback = null;
    if (playback) {
      await playback.close();
    }
  }

  private setStatus(next: LiveConnectionStatus): void {
    if (this.status !== next) {
      this.status = next;
      this.callbacks.onStatusChange?.(next);
    }
  }

  private setUserSpeaking(next: boolean): void {
    if (this.userSpeaking !== next) {
      this.userSpeaking = next;
      this.callbacks.onUserSpeakingChange?.(next);
    }
  }
}
