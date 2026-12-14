import {
  FunctionResponseScheduling,
  GoogleGenAI,
  InteractionStatus,
  Modality,
  ThinkingLevel,
  type FunctionCall,
  type FunctionResponse,
  type LiveCallbacks,
  type LiveClientContextUpdate,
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
  MAX_RECONNECT_ATTEMPTS,
  MIC_PAUSE_SUSPEND_MS,
  RECONNECT_STABLE_MS,
  SPEECH_RMS_THRESHOLD,
  USER_SPEAKING_HOLD_MS,
  supportsContextUpdate,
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
  sendContextUpdate?: (params: LiveClientContextUpdate) => void;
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
  /** Duration (ms) of continuous mic pause before suspending the WebSocket (default 90_000 ms; 0 disables) */
  micPauseSuspendMs?: number;
  /** Maximum automatic reconnect attempts on GoAway / unexpected close (default 3) */
  maxReconnectAttempts?: number;
  /** Base reconnect delay (ms) for exponential backoff on unexpected disconnects (default 300 ms) */
  reconnectBaseDelayMs?: number;
  /** Duration (ms) a reconnected socket must stay stable before resetting `reconnectAttempts` (default 30_000 ms) */
  reconnectStableMs?: number;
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

class PreSetupConnectError extends Error {
  readonly closeEvent: CloseEvent | null;
  readonly rawError: unknown;

  constructor(closeEvent: CloseEvent | null, rawError: unknown) {
    super(rawError instanceof Error ? rawError.message : String(rawError));
    this.name = 'PreSetupConnectError';
    this.closeEvent = closeEvent;
    this.rawError = rawError;
  }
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

function parseDurationMs(duration?: string): number | null {
  if (!duration) {
    return null;
  }
  const trimmed = duration.trim();
  const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(trimmed);
  if (msMatch) {
    return Math.round(Number(msMatch[1]));
  }
  const secMatch = /^(\d+(?:\.\d+)?)s$/i.exec(trimmed);
  if (secMatch) {
    return Math.round(Number(secMatch[1]) * 1000);
  }
  const minSecMatch = /^(\d+)m(\d+(?:\.\d+)?)s$/i.exec(trimmed);
  if (minSecMatch) {
    return Math.round(Number(minSecMatch[1]) * 60_000 + Number(minSecMatch[2]) * 1000);
  }
  return null;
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
  if (briefing.boardOrientation) {
    lines.push(
      `Brettausrichtung: ${briefing.boardOrientation === 'black' ? 'Schwarz unten' : 'Weiß unten'}`,
    );
  }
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

function classifyCloseReasonText(reason: string): 'inactivity' | 'quota' | 'auth' | 'model' | null {
  const lower = reason.toLowerCase();
  if (!lower) {
    return null;
  }

  // Strict evaluation order per H7: inactivity -> quota -> API key/permission -> model
  if (
    lower.includes('inactivity') ||
    lower.includes('idle') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return 'inactivity';
  }
  if (
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit')
  ) {
    return 'quota';
  }
  if (
    lower.includes('api key') ||
    lower.includes('api_key') ||
    lower.includes('permission') ||
    lower.includes('unauthorized') ||
    lower.includes('unauthenticated') ||
    lower.includes('invalid key')
  ) {
    return 'auth';
  }
  if (
    lower.includes('model') ||
    lower.includes('not found') ||
    lower.includes('not supported') ||
    lower.includes('invalid argument')
  ) {
    return 'model';
  }
  return null;
}

/**
 * Formats a WebSocket CloseEvent into an accurate German error message.
 * Evaluates server reason text FIRST (inactivity -> quota -> API key -> model),
 * only falling back to close codes if text gives no match, and always preserves the original server text.
 */
export function formatCloseReason(event: Pick<CloseEvent, 'code' | 'reason'>): string {
  const reason = event.reason?.trim() || '';
  const suffix = reason ? `${event.code}: ${reason}` : `Code ${event.code}`;
  const category = classifyCloseReasonText(reason);

  if (category === 'inactivity') {
    return `Verbindung wegen Inaktivität vom Server beendet (${suffix}).`;
  }
  if (category === 'quota') {
    return `API-Kontingent erschöpft. Bitte Kontingent in Google AI Studio prüfen (${suffix}).`;
  }
  if (category === 'auth') {
    return `API-Key ungültig oder fehlende Berechtigung für die Gemini Live API. Bitte API-Key in den Einstellungen prüfen (${suffix}).`;
  }
  if (category === 'model') {
    return `Das gewählte Gemini-Live-Modell oder die Konfiguration wurde vom Server abgelehnt. Bitte Modell in den Einstellungen prüfen (${suffix}).`;
  }

  // Fallback to WebSocket close codes only when reason text yielded no classification
  if (event.code === 1008) {
    return `Verbindung aus Richtlinien- oder Berechtigungsgründen abgelehnt (${suffix}).`;
  }
  if (event.code === 1007) {
    return `Ungültige Anfrage- oder Modellkonfiguration (${suffix}).`;
  }
  if (event.code === 1011) {
    return `Interner Serverfehler der Gemini Live API (${suffix}).`;
  }
  return `Verbindung unerwartet getrennt (${suffix}).`;
}

function isFatalCloseEvent(event: Pick<CloseEvent, 'code' | 'reason'>): boolean {
  const category = classifyCloseReasonText(event.reason?.trim() || '');
  if (category === 'auth' || category === 'model' || category === 'quota') {
    return true;
  }
  if (category === 'inactivity') {
    return false;
  }
  // 1007 = invalid payload/config; retrying the exact same setup won't succeed
  return event.code === 1007;
}

async function stopLocalAudio(
  capture: AudioCaptureLike | null,
  playback: AudioPlaybackLike | null,
): Promise<void> {
  if (capture) {
    try {
      await capture.stop();
    } catch {
      // Ignore cleanup errors on stale capture
    }
  }
  if (playback) {
    try {
      await playback.close();
    } catch {
      // Ignore cleanup errors on stale playback
    }
  }
}

/**
 * BYOK browser controller for Google Gemini Live API sessions.
 * Manages WebSocket setup (`@google/genai@3.9.0` ordering), 16 kHz mic streaming, 24 kHz audio
 * playback, non-blocking board tool dispatch with chess.js guardrail responses, instant barge-in
 * flushing, silent/prompting board context briefings, Session Resumption (GoAway with timeLeft /
 * transient drops / 90s mic-pause suspend), and strict real-activity inactivity auto-disconnect.
 */
export class GeminiLiveClient {
  private readonly toolExecutor: ToolExecutor;
  private readonly callbacks: GeminiLiveClientCallbacks;
  private readonly defaultThinkingLevel: ThinkingLevel;
  private readonly micPauseSuspendMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectStableMs: number;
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
  private lastSettings: LiveSettings | null = null;
  private activeModel = '';
  private activeThinkingLevel: ThinkingLevel = ThinkingLevel.MINIMAL;
  private setupSkillLevel: SkillLevel = 'beginner';
  private inactivityMinutes = DEFAULT_INACTIVITY_MINUTES;
  private micMuted = false;
  private tutorMuted = false;
  private userSpeaking = false;
  private setupReady = false;
  private setupFlushed = false;
  private pendingSocketWasReconnect = false;
  private tutorTurnActive = false;
  private interactionStatus: InteractionStatus | null = null;
  private deferredPromptAfterTurn = false;

  /** Incremented on every new connect() or disconnect() (logical session identity) */
  private connectionId = 0;
  /** Incremented on every WebSocket swap/suspend within the same logical session */
  private activeSocketId = 0;

  /** Session Resumption state (H3, H4, R5, R6) */
  private resumptionHandle: string | null = null;
  private isReconnecting = false;
  private reconnectAttempts = 0;
  private suspendedForMicPause = false;
  private pendingGoAwayReconnect = false;

  /** Latest state preserved across connecting / reconnecting / mic-pause suspend (M1, R1, H4) */
  private latestBriefing: PositionBriefing | null = null;
  private pendingBoardUpdate: PendingBoardUpdate | null = null;
  private pendingSkillLevelUpdate: SkillLevel | null = null;

  private cancelledToolCallIds = new Set<string>();
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private userSpeakingTimer: ReturnType<typeof setTimeout> | null = null;
  private micPauseSuspendTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectStabilityTimer: ReturnType<typeof setTimeout> | null = null;
  private goAwayDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: GeminiLiveClientOptions) {
    this.toolExecutor = options.toolExecutor;
    this.callbacks = options.callbacks ?? {};
    this.defaultThinkingLevel = options.thinkingLevel ?? ThinkingLevel.MINIMAL;
    this.activeThinkingLevel = this.defaultThinkingLevel;
    this.micPauseSuspendMs = options.micPauseSuspendMs ?? MIC_PAUSE_SUSPEND_MS;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 300;
    this.reconnectStableMs = options.reconnectStableMs ?? RECONNECT_STABLE_MS;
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
    return this.status === 'connected' && (this.session !== null || this.suspendedForMicPause);
  }

  isSuspendedForMicPause(): boolean {
    return this.suspendedForMicPause;
  }

  getResumptionHandle(): string | null {
    return this.resumptionHandle;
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
    this.lastSettings = { ...settings, apiKey };
    this.activeModel = settings.model.trim() || DEFAULT_LIVE_MODEL;
    this.activeThinkingLevel = this.resolveThinkingLevel(settings.thinkingLevel);
    this.setupSkillLevel = settings.skillLevel;
    this.inactivityMinutes =
      typeof settings.inactivityMinutes === 'number' && Number.isFinite(settings.inactivityMinutes)
        ? Math.max(0, settings.inactivityMinutes)
        : DEFAULT_INACTIVITY_MINUTES;
    this.setupReady = false;
    this.setupFlushed = false;
    this.pendingSocketWasReconnect = false;
    this.tutorTurnActive = false;
    this.interactionStatus = null;
    this.deferredPromptAfterTurn = false;
    this.resumptionHandle = null;
    this.isReconnecting = false;
    this.reconnectAttempts = 0;
    this.suspendedForMicPause = false;
    this.pendingGoAwayReconnect = false;
    this.pendingSkillLevelUpdate = null;
    this.cancelledToolCallIds.clear();

    if (options?.initialBriefing) {
      this.latestBriefing = options.initialBriefing;
      this.pendingBoardUpdate = { briefing: options.initialBriefing, promptTutor: false };
    } else if (this.latestBriefing) {
      this.pendingBoardUpdate = { briefing: this.latestBriefing, promptTutor: false };
    } else {
      this.pendingBoardUpdate = null;
    }

    this.callbacks.onError?.(null);
    this.setStatus('connecting');

    // Initialize local playback & capture; assign instance refs so disconnect() can cancel in-flight getUserMedia (H1)
    const localPlayback = this.createAudioPlaybackFn({
      onSpeakingChange: (speaking) => {
        if (this.connectionId === myConnectionId) {
          this.callbacks.onTutorSpeakingChange?.(speaking);
          if (!speaking) {
            this.onTutorIdle(myConnectionId);
          }
        }
      },
    });
    localPlayback.setMuted(this.tutorMuted);
    this.audioPlayback = localPlayback;

    const localCapture = this.createAudioCaptureFn({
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
    this.audioCapture = localCapture;

    try {
      await localPlayback.resume();
      if (this.connectionId !== myConnectionId) {
        await stopLocalAudio(localCapture, localPlayback);
        return;
      }

      await localCapture.start(this.micMuted);
      if (this.connectionId !== myConnectionId) {
        await stopLocalAudio(localCapture, localPlayback);
        return;
      }

      const activeSettings = this.lastSettings;
      if (!activeSettings) {
        await stopLocalAudio(localCapture, localPlayback);
        return;
      }

      const opened = await this.openSocket(myConnectionId, activeSettings, false);
      if (!opened && this.connectionId !== myConnectionId) {
        await stopLocalAudio(localCapture, localPlayback);
        return;
      }
    } catch (err) {
      if (this.connectionId !== myConnectionId) {
        await stopLocalAudio(localCapture, localPlayback);
        return;
      }
      await this.cleanupResources();
      // R3: prefer classified German close reason from pre-setup onclose over raw English SDK error
      const message =
        err instanceof PreSetupConnectError && err.closeEvent
          ? formatCloseReason(err.closeEvent)
          : err instanceof Error
            ? err.message
            : 'Verbindung zur Gemini Live API konnte nicht hergestellt werden.';
      this.callbacks.onError?.(message);
      this.setStatus('error');
    }
  }

  /**
   * Sends a silent (or prompting) board context briefing to the active Gemini Live session.
   * Always caches `latestBriefing` and queues during connecting/reconnecting/mic-pause suspend (M1, R1, H3).
   * If `promptTutor` is true while the tutor is currently speaking (or LOW-thinking IN_PROGRESS),
   * sends context silently first and defers `turnComplete: true` until the tutor is idle (H5, R10).
   */
  sendBoardUpdate(briefing: PositionBriefing, options?: { promptTutor?: boolean }): void {
    const promptTutor = Boolean(options?.promptTutor);
    this.latestBriefing = briefing;

    if (this.status === 'disconnected' || this.status === 'error') {
      return;
    }

    // Real user/board interaction always counts as activity (R2)
    this.recordActivity();

    if (this.suspendedForMicPause) {
      this.pendingBoardUpdate = { briefing, promptTutor };
      if (promptTutor) {
        this.suspendedForMicPause = false;
        void this.reconnectSession(this.connectionId, {
          immediate: true,
          resetAttempts: true,
        });
      }
      return;
    }

    if (!this.session || !this.setupReady) {
      this.pendingBoardUpdate = { briefing, promptTutor };
      return;
    }

    this.transmitBoardUpdate(briefing, promptTutor, { resetMicPauseTimer: true });
  }

  /**
   * Informs a live session when the user switches Einsteiger / Fortgeschritten mid-session.
   * Uses `sendContextUpdate({ systemInstruction })` ONLY for models that support it (Gemini 4 Live, R10),
   * falling back to `sendClientContent` on Gemini 3.1 and custom models.
   * Preserves changes made during connecting/reconnecting/mic-pause suspend (M1, R1).
   */
  sendSkillLevelUpdate(skillLevel: SkillLevel): void {
    if (this.lastSettings) {
      this.lastSettings = { ...this.lastSettings, skillLevel };
    }

    if (this.status === 'disconnected' || this.status === 'error') {
      return;
    }

    this.recordActivity();

    if (!this.session || !this.setupReady || this.suspendedForMicPause) {
      this.pendingSkillLevelUpdate = skillLevel;
      return;
    }

    this.applySkillLevelToActiveSession(skillLevel);
  }

  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
    this.audioCapture?.setMuted(muted);

    if (muted) {
      this.setUserSpeaking(false);
      this.callbacks.onMicLevel?.(0);
      if (this.session && this.status === 'connected' && !this.suspendedForMicPause) {
        try {
          this.session.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // Ignore if socket already closing
        }
        this.scheduleMicPauseSuspend();
      }
    } else {
      this.clearMicPauseSuspendTimer();
      this.recordActivity();
      if (this.suspendedForMicPause && this.status === 'connected') {
        // H3: seamlessly restore the suspended session via Session Resumption
        this.suspendedForMicPause = false;
        void this.reconnectSession(this.connectionId, {
          immediate: true,
          resetAttempts: true,
        });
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
    if (this.lastSettings) {
      this.lastSettings = { ...this.lastSettings, inactivityMinutes: this.inactivityMinutes };
    }
    if (this.status === 'connected' || this.status === 'reconnecting') {
      this.resetInactivityTimer();
    }
  }

  async disconnect(): Promise<void> {
    this.connectionId++;
    this.activeSocketId++;
    this.setupReady = false;
    this.setupFlushed = false;
    this.pendingSocketWasReconnect = false;
    this.tutorTurnActive = false;
    this.interactionStatus = null;
    this.deferredPromptAfterTurn = false;
    this.isReconnecting = false;
    this.reconnectAttempts = 0;
    this.suspendedForMicPause = false;
    this.pendingGoAwayReconnect = false;
    this.resumptionHandle = null;
    this.pendingBoardUpdate = null;
    this.pendingSkillLevelUpdate = null;
    this.cancelledToolCallIds.clear();

    this.clearReconnectTimer();
    this.clearReconnectStabilityTimer();
    this.clearMicPauseSuspendTimer();
    this.clearGoAwayDeadlineTimer();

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

  private async openSocket(
    myConnectionId: number,
    settings: LiveSettings,
    isReconnect: boolean,
  ): Promise<boolean> {
    const mySocketId = ++this.activeSocketId;
    this.setupReady = false;
    this.setupFlushed = false;
    this.pendingSocketWasReconnect = isReconnect;
    this.setupSkillLevel = settings.skillLevel;

    // R3: capture pre-setup CloseEvent so openSocket()'s single catch path classifies it cleanly
    let preSetupCloseEvent: CloseEvent | null = null;

    const config = this.buildConnectConfig(settings);

    let session: LiveSessionHandle;
    try {
      session = await this.connectSessionFn({
        apiKey: settings.apiKey,
        model: this.activeModel,
        config,
        callbacks: {
          onopen: () => {
            if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
              return;
            }
            if (!isReconnect) {
              this.setStatus('connected');
              // Start initial inactivity countdown on user-initiated connect (NOT on automatic reconnects, R2)
              this.recordActivity();
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
              return;
            }
            this.handleServerMessage(message, myConnectionId, mySocketId);
          },
          onerror: (event: ErrorEvent) => {
            if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
              return;
            }
            // Before setupComplete, onclose + connect() rejection handle errors via a single path (R3)
            if (!this.setupReady || this.isReconnecting) {
              return;
            }
            const detail =
              event?.message ||
              (event?.error instanceof Error ? event.error.message : '') ||
              'Verbindungsfehler zur Gemini Live API.';
            this.callbacks.onError?.(detail);
          },
          onclose: (event: CloseEvent) => {
            if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
              return;
            }
            if (!this.setupReady) {
              // R3: SDK 3.9.0 fires onclose AND rejects connect() before setup completes.
              // Store event here and let the catch block decide fatal vs retry once.
              preSetupCloseEvent = event;
              return;
            }
            this.handleSocketClose(event, myConnectionId);
          },
        },
      });
    } catch (err) {
      if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
        return false;
      }
      throw new PreSetupConnectError(preSetupCloseEvent, err);
    }

    if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
      try {
        session.close();
      } catch {
        // Ignore stale session close error
      }
      return false;
    }

    this.session = session;

    // R1: SDK 3.9.0 delivers setupComplete BEFORE resolving connect(), so flush here once session exists
    this.flushAfterSetup(myConnectionId, mySocketId);

    if (this.status === 'connecting') {
      this.setStatus('connected');
      if (!isReconnect) {
        this.recordActivity();
      }
    }
    return true;
  }

  /**
   * R1: Single idempotent post-setup flush that runs ONLY once BOTH `setupReady` AND `this.session`
   * are available. Called from both `setupComplete` and right after `this.session = session`.
   * Does NOT call `recordActivity()` so automatic reconnects never defeat the inactivity timer (R2).
   */
  private flushAfterSetup(myConnectionId: number, mySocketId: number): void {
    if (!this.setupReady || !this.session || this.setupFlushed) {
      return;
    }
    if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
      return;
    }

    this.setupFlushed = true;
    const wasReconnect = this.pendingSocketWasReconnect;
    this.pendingSocketWasReconnect = false;
    this.isReconnecting = false;
    this.pendingGoAwayReconnect = false;
    this.clearGoAwayDeadlineTimer();
    this.setStatus('connected');

    // R6: only reset reconnectAttempts after the connection proves stable for RECONNECT_STABLE_MS
    // (or when the tutor actually produces a response)
    this.armReconnectStabilityTimer(myConnectionId, mySocketId);

    // M1 & R1: flush queued skillLevel change only now that `this.session` is ready
    if (this.pendingSkillLevelUpdate && this.pendingSkillLevelUpdate !== this.setupSkillLevel) {
      const nextLevel = this.pendingSkillLevelUpdate;
      if (this.applySkillLevelToActiveSession(nextLevel)) {
        this.pendingSkillLevelUpdate = null;
      }
    } else {
      this.pendingSkillLevelUpdate = null;
    }

    // M1, R1, R5 & H4: flush queued board update or re-sync latest briefing after reconnect.
    // Note: transmitBoardUpdate manages deferredPromptAfterTurn itself (clearing it only when
    // turnComplete: true is actually sent, and keeping it deferred if audioPlayback is still draining).
    if (this.pendingBoardUpdate) {
      const queued = this.pendingBoardUpdate;
      const shouldPrompt = queued.promptTutor || this.deferredPromptAfterTurn;
      if (
        this.transmitBoardUpdate(queued.briefing, shouldPrompt, {
          resetMicPauseTimer: false,
        })
      ) {
        this.pendingBoardUpdate = null;
      }
    } else if (wasReconnect && this.latestBriefing) {
      const shouldPrompt = this.deferredPromptAfterTurn;
      this.transmitBoardUpdate(this.latestBriefing, shouldPrompt, {
        resetMicPauseTimer: false,
      });
    }

    if (this.micMuted) {
      this.scheduleMicPauseSuspend();
    }
  }

  private handleSocketClose(event: CloseEvent, myConnectionId: number): void {
    const wasActive =
      this.status === 'connected' ||
      this.status === 'connecting' ||
      this.status === 'reconnecting';
    const isNormalClose = event.code === 1000 || event.code === 1001;
    // S2: capture pendingGoAwayReconnect before clearing so a 1000/1001 close
    // during the GoAway speech grace window still triggers Session Resumption.
    const wasPendingGoAway = this.pendingGoAwayReconnect;

    this.session = null;
    this.setupReady = false;
    this.setupFlushed = false;
    this.tutorTurnActive = false;
    this.interactionStatus = null;
    this.pendingGoAwayReconnect = false;
    this.clearMicPauseSuspendTimer();
    this.clearReconnectStabilityTimer();
    this.clearGoAwayDeadlineTimer();

    if (!wasActive || this.suspendedForMicPause) {
      return;
    }

    if (isNormalClose && !this.isReconnecting && !wasPendingGoAway) {
      void this.cleanupResources();
      this.setStatus('disconnected');
      return;
    }

    if (!isFatalCloseEvent(event) && this.reconnectAttempts < this.maxReconnectAttempts) {
      // H4 & S2: attempt transparent reconnect with Session Resumption while keeping mic/playback alive
      void this.reconnectSession(myConnectionId, {
        immediate: wasPendingGoAway,
        fallbackError: wasPendingGoAway
          ? 'Die Gemini-Sitzung wurde serverseitig beendet und konnte nicht automatisch fortgesetzt werden.'
          : formatCloseReason(event),
      });
      return;
    }

    // Fatal close (invalid API key, bad model, quota exhausted) or retries exhausted
    this.isReconnecting = false;
    this.clearReconnectTimer();
    void this.cleanupResources();
    this.callbacks.onError?.(formatCloseReason(event));
    this.setStatus('error');
  }

  private async reconnectSession(
    myConnectionId: number,
    options: { immediate: boolean; resetAttempts?: boolean; fallbackError?: string },
  ): Promise<void> {
    if (this.connectionId !== myConnectionId || !this.lastSettings) {
      return;
    }
    if (this.isReconnecting && !options.immediate) {
      return;
    }

    this.clearReconnectTimer();
    this.clearReconnectStabilityTimer();
    this.clearMicPauseSuspendTimer();
    this.clearGoAwayDeadlineTimer();
    this.pendingGoAwayReconnect = false;

    if (options.resetAttempts) {
      this.reconnectAttempts = 0;
    } else {
      this.reconnectAttempts++;
    }

    if (this.reconnectAttempts > this.maxReconnectAttempts) {
      this.isReconnecting = false;
      await this.cleanupResources();
      this.callbacks.onError?.(
        options.fallbackError ||
          'Verbindung zur Gemini Live API konnte nach mehreren Versuchen nicht wiederhergestellt werden.',
      );
      this.setStatus('error');
      return;
    }

    this.isReconnecting = true;
    this.setupReady = false;
    this.setupFlushed = false;
    this.tutorTurnActive = false;
    this.interactionStatus = null;
    // R5: intentionally preserve `deferredPromptAfterTurn` across reconnect so pending move prompts survive!
    this.setStatus('reconnecting');

    // Close any previous socket quietly without triggering handleSocketClose
    this.activeSocketId++;
    const prevSession = this.session;
    this.session = null;
    if (prevSession) {
      try {
        prevSession.close();
      } catch {
        // Ignore close error on superseded socket
      }
    }

    const delayMs = options.immediate
      ? 0
      : this.reconnectBaseDelayMs * Math.pow(2, Math.max(0, this.reconnectAttempts - 1));

    const runAttempt = async () => {
      if (this.connectionId !== myConnectionId || !this.lastSettings) {
        return;
      }
      try {
        const opened = await this.openSocket(myConnectionId, this.lastSettings, true);
        if (!opened || this.connectionId !== myConnectionId) {
          return;
        }
        this.callbacks.onError?.(null);
      } catch (err) {
        if (this.connectionId !== myConnectionId) {
          return;
        }
        // R3: single classification path for pre-setup reconnect failures — never retry fatal errors!
        const closeEvent = err instanceof PreSetupConnectError ? err.closeEvent : null;
        const fatal = closeEvent ? isFatalCloseEvent(closeEvent) : false;
        const msg = closeEvent
          ? formatCloseReason(closeEvent)
          : err instanceof Error
            ? err.message
            : options.fallbackError || 'Wiederverbindung fehlgeschlagen.';

        if (!fatal && this.reconnectAttempts < this.maxReconnectAttempts) {
          this.isReconnecting = false;
          void this.reconnectSession(myConnectionId, {
            immediate: false,
            fallbackError: msg,
          });
        } else {
          this.isReconnecting = false;
          await this.cleanupResources();
          this.callbacks.onError?.(msg);
          this.setStatus('error');
        }
      }
    };

    if (delayMs === 0) {
      await runAttempt();
    } else {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        void runAttempt();
      }, delayMs);
    }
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
      sessionResumption: this.resumptionHandle ? { handle: this.resumptionHandle } : {},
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

  private isInteractionInProgress(): boolean {
    return this.interactionStatus === InteractionStatus.IN_PROGRESS;
  }

  private isTutorBusy(): boolean {
    return (
      this.tutorTurnActive ||
      Boolean(this.audioPlayback?.isSpeaking()) ||
      this.isInteractionInProgress()
    );
  }

  private transmitBoardUpdate(
    briefing: PositionBriefing,
    promptTutor: boolean,
    opts: { resetMicPauseTimer: boolean },
  ): boolean {
    if (!this.session || !this.setupReady) {
      return false;
    }

    const body = briefing.summaryText?.trim() || formatFallbackBriefing(briefing);
    const text = body.startsWith('[BRETT-UPDATE') ? body : `[BRETT-UPDATE]\n${body}`;

    const shouldDeferPrompt = promptTutor && this.isTutorBusy();

    if (!promptTutor) {
      this.deferredPromptAfterTurn = false;
    }

    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [{ text }],
          },
        ],
        turnComplete: promptTutor && !shouldDeferPrompt,
      });
      if (shouldDeferPrompt) {
        this.deferredPromptAfterTurn = true;
      } else if (promptTutor) {
        this.deferredPromptAfterTurn = false;
      }
      if (opts.resetMicPauseTimer && this.micMuted) {
        // R5: any client message resets the 90s mic-pause suspend countdown
        this.scheduleMicPauseSuspend();
      }
      return true;
    } catch (err) {
      this.callbacks.onError?.(
        err instanceof Error ? err.message : 'Brett-Update konnte nicht gesendet werden.',
      );
      return false;
    }
  }

  private applySkillLevelToActiveSession(skillLevel: SkillLevel): boolean {
    if (!this.session) {
      return false;
    }
    this.setupSkillLevel = skillLevel;
    try {
      // R10: use sendContextUpdate ONLY for models that support it (Gemini 4 Live)
      if (
        supportsContextUpdate(this.activeModel) &&
        typeof this.session.sendContextUpdate === 'function'
      ) {
        this.session.sendContextUpdate({
          systemInstruction: {
            parts: [{ text: buildSystemPrompt(skillLevel) }],
          },
        });
      } else {
        const text =
          skillLevel === 'advanced'
            ? '[NIVEAU-WECHSEL] Der Lernende hat auf „Fortgeschritten“ gewechselt. Erkläre ab jetzt konkreter mit Plänen, Varianten und Praxis-Statistiken (weiterhin kurz, 2–4 Sätze, immer visuell am Brett).'
            : '[NIVEAU-WECHSEL] Der Lernende hat auf „Einsteiger“ gewechselt. Erkläre ab jetzt besonders einfach, alltagssprachlich, ohne Stockfish-Zahlen und mit sehr deutlichem Markieren am Brett.';
        this.session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: false,
        });
      }
      if (this.micMuted) {
        this.scheduleMicPauseSuspend();
      }
      return true;
    } catch {
      return false;
    }
  }

  private handleMicChunk(base64: string, rms: number): void {
    if (rms >= SPEECH_RMS_THRESHOLD) {
      this.setUserSpeaking(true);
      this.deferredPromptAfterTurn = false;
      this.recordActivity();
      if (this.userSpeakingTimer) {
        clearTimeout(this.userSpeakingTimer);
      }
      this.userSpeakingTimer = setTimeout(() => {
        this.userSpeakingTimer = null;
        this.setUserSpeaking(false);
      }, USER_SPEAKING_HOLD_MS);
    }

    if (!this.session || this.status !== 'connected' || this.suspendedForMicPause) {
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

  private handleServerMessage(
    message: LiveServerMessage,
    myConnectionId: number,
    mySocketId: number,
  ): void {
    if (message.sessionResumptionUpdate) {
      const update = message.sessionResumptionUpdate;
      if (update.resumable && update.newHandle) {
        this.resumptionHandle = update.newHandle;
      }
    }

    if (message.setupComplete) {
      this.setupReady = true;
      // R1: flush if `this.session` is already assigned; otherwise openSocket() calls flushAfterSetup() right after assigning `this.session`
      this.flushAfterSetup(myConnectionId, mySocketId);
    }

    if (message.toolCallCancellation?.ids) {
      for (const id of message.toolCallCancellation.ids) {
        this.cancelledToolCallIds.add(id);
      }
    }

    const serverContent = message.serverContent;
    if (serverContent?.interactionStatus) {
      this.interactionStatus = serverContent.interactionStatus;
    }

    if (serverContent?.interrupted) {
      this.tutorTurnActive = false;
      // R5: only clear deferredPromptAfterTurn if the user actually spoke (barge-in),
      // not if a silent clientContent update caused an internal interruption.
      if (this.userSpeaking) {
        this.deferredPromptAfterTurn = false;
      }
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
          this.tutorTurnActive = true;
          // R6: tutor produced a real response -> connection is healthy, reset reconnectAttempts
          this.reconnectAttempts = 0;
          this.clearReconnectStabilityTimer();
          this.audioPlayback?.enqueueBase64Pcm(part.inlineData.data);
          this.recordActivity();
        }
      }
      if (part.functionCall) {
        inlineFunctionCalls.push(part.functionCall);
      }
    }

    if (serverContent?.turnComplete) {
      this.tutorTurnActive = false;
      this.onTutorIdle(myConnectionId);
    } else if (serverContent?.interactionStatus === InteractionStatus.IDLE) {
      // R10: in LOW thinking mode, interactionStatus IDLE marks completion of background reasoning
      this.onTutorIdle(myConnectionId);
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
      this.reconnectAttempts = 0;
      this.clearReconnectStabilityTimer();
      this.recordActivity();
      for (const call of allCalls) {
        void this.dispatchToolCall(call, myConnectionId, mySocketId);
      }
    }

    if (message.goAway) {
      this.handleGoAway(message.goAway.timeLeft, myConnectionId);
    }
  }

  private handleGoAway(timeLeft: string | undefined, myConnectionId: number): void {
    const fallbackError =
      'Die Gemini-Sitzung wurde serverseitig beendet und konnte nicht automatisch fortgesetzt werden.';

    // R5: if tutor is currently speaking, wait for turn end (bounded by timeLeft - 5s) before reconnecting
    if (this.isTutorBusy()) {
      const timeLeftMs = parseDurationMs(timeLeft);
      const maxWaitMs = timeLeftMs !== null ? Math.max(0, timeLeftMs - 5000) : 0;
      if (maxWaitMs > 0) {
        this.pendingGoAwayReconnect = true;
        this.clearGoAwayDeadlineTimer();
        this.goAwayDeadlineTimer = setTimeout(() => {
          this.goAwayDeadlineTimer = null;
          if (this.connectionId !== myConnectionId || !this.pendingGoAwayReconnect) {
            return;
          }
          this.pendingGoAwayReconnect = false;
          void this.reconnectSession(myConnectionId, {
            immediate: true,
            fallbackError,
          });
        }, maxWaitMs);
        return;
      }
    }

    void this.reconnectSession(myConnectionId, {
      immediate: true,
      fallbackError,
    });
  }

  /**
   * Called whenever tutor output/audio/reasoning reaches idle.
   * Coordinates pending GoAway reconnects, deferred board prompts, and mic-pause suspend cleanly (R5, R10).
   */
  private onTutorIdle(myConnectionId: number): void {
    if (this.connectionId !== myConnectionId || this.isTutorBusy()) {
      return;
    }

    // R5: if GoAway arrived while tutor was speaking, reconnect NOW (preserving deferredPromptAfterTurn!)
    if (this.pendingGoAwayReconnect) {
      this.pendingGoAwayReconnect = false;
      this.clearGoAwayDeadlineTimer();
      void this.reconnectSession(myConnectionId, {
        immediate: true,
        fallbackError:
          'Die Gemini-Sitzung wurde serverseitig beendet und konnte nicht automatisch fortgesetzt werden.',
      });
      return;
    }

    // H5 & R10: flush deferred prompt once tutor finished speaking AND interactionStatus is IDLE
    if (this.deferredPromptAfterTurn) {
      if (!this.userSpeaking && this.session && this.setupReady && !this.suspendedForMicPause) {
        this.deferredPromptAfterTurn = false;
        try {
          this.session.sendClientContent({ turnComplete: true });
          this.recordActivity();
          if (this.micMuted) {
            this.scheduleMicPauseSuspend();
          }
        } catch {
          // Socket may be closing
        }
        return;
      }
    }

    // R5: if mic is paused and tutor just finished speaking, re-arm the 90s pause timer cleanly
    if (this.micMuted && this.status === 'connected' && !this.suspendedForMicPause) {
      this.scheduleMicPauseSuspend();
    }
  }

  private async dispatchToolCall(
    call: FunctionCall,
    myConnectionId: number,
    mySocketId: number,
  ): Promise<void> {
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

    if (this.connectionId !== myConnectionId || this.activeSocketId !== mySocketId) {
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
      const stepDelay = result.demonstration.stepDelayMs ?? 900;
      const estimatedDurationMs =
        typeof result.durationMs === 'number'
          ? result.durationMs
          : (result.demonstration.moves.length + 1) * stepDelay;
      responsePayload.demonstratedMovesDe = result.demonstration.movesDe;
      responsePayload.returnToCurrent = result.demonstration.returnToCurrent;
      responsePayload.durationMs = estimatedDurationMs;
    } else if (typeof result.durationMs === 'number') {
      responsePayload.durationMs = result.durationMs;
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
      if (this.micMuted) {
        this.scheduleMicPauseSuspend();
      }
    } catch {
      // Socket may already be closing
    }
  }

  private scheduleMicPauseSuspend(): void {
    this.clearMicPauseSuspendTimer();
    if (
      this.micPauseSuspendMs <= 0 ||
      !this.micMuted ||
      this.status !== 'connected' ||
      this.suspendedForMicPause
    ) {
      return;
    }

    const myConnectionId = this.connectionId;
    this.micPauseSuspendTimer = setTimeout(() => {
      this.micPauseSuspendTimer = null;
      if (
        this.connectionId !== myConnectionId ||
        !this.micMuted ||
        this.status !== 'connected' ||
        this.suspendedForMicPause
      ) {
        return;
      }
      // R5: NEVER cut off the tutor mid-sentence during mic pause; onTutorIdle re-arms once tutor finishes
      if (this.isTutorBusy()) {
        return;
      }
      // H3 Variant A: cleanly suspend the WebSocket before Gemini's 120s inactivity cutoff
      // while keeping the resumption handle, audio objects, and user inactivity timer alive.
      this.suspendedForMicPause = true;
      this.setupReady = false;
      this.setupFlushed = false;
      this.tutorTurnActive = false;
      this.interactionStatus = null;
      this.activeSocketId++;
      this.clearReconnectStabilityTimer();
      this.clearGoAwayDeadlineTimer();
      const activeSession = this.session;
      this.session = null;
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // Ignore close error on pause suspend
        }
      }
    }, this.micPauseSuspendMs);
  }

  private armReconnectStabilityTimer(myConnectionId: number, mySocketId: number): void {
    this.clearReconnectStabilityTimer();
    if (this.reconnectAttempts === 0 || this.reconnectStableMs <= 0) {
      return;
    }
    this.reconnectStabilityTimer = setTimeout(() => {
      this.reconnectStabilityTimer = null;
      if (
        this.connectionId === myConnectionId &&
        this.activeSocketId === mySocketId &&
        this.status === 'connected'
      ) {
        this.reconnectAttempts = 0;
      }
    }, this.reconnectStableMs);
  }

  private clearMicPauseSuspendTimer(): void {
    if (this.micPauseSuspendTimer) {
      clearTimeout(this.micPauseSuspendTimer);
      this.micPauseSuspendTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearReconnectStabilityTimer(): void {
    if (this.reconnectStabilityTimer) {
      clearTimeout(this.reconnectStabilityTimer);
      this.reconnectStabilityTimer = null;
    }
  }

  private clearGoAwayDeadlineTimer(): void {
    if (this.goAwayDeadlineTimer) {
      clearTimeout(this.goAwayDeadlineTimer);
      this.goAwayDeadlineTimer = null;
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
    if (
      this.inactivityMinutes <= 0 ||
      (this.status !== 'connected' && this.status !== 'reconnecting')
    ) {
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
    if (this.status !== 'connected' && this.status !== 'reconnecting') {
      return;
    }
    await this.disconnect();
    // N7: single-source the inactivity notice — delegate to onInactivityDisconnect when provided,
    // and fall back to onError only when no dedicated inactivity handler is attached.
    if (this.callbacks.onInactivityDisconnect) {
      this.callbacks.onInactivityDisconnect(minutes);
    } else {
      this.callbacks.onError?.(
        `Gespräch nach ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} Inaktivität automatisch getrennt.`,
      );
    }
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
    this.clearMicPauseSuspendTimer();
    this.clearReconnectTimer();
    this.clearReconnectStabilityTimer();
    this.clearGoAwayDeadlineTimer();

    this.setUserSpeaking(false);
    this.callbacks.onTutorSpeakingChange?.(false);
    this.callbacks.onMicLevel?.(0);

    const capture = this.audioCapture;
    this.audioCapture = null;

    const playback = this.audioPlayback;
    this.audioPlayback = null;

    await stopLocalAudio(capture, playback);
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
