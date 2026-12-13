import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChessService,
  buildPositionBriefing,
  createPositionBriefing,
  lichessExplorer,
  openingsDb,
  stockfishClient,
  trapsDb,
} from './chess';
import {
  ChessBoardView,
  MoveList,
  SettingsModal,
  VoiceControls,
} from './components';
import type { ModelPresetOption } from './components';
import { GEMINI_LIVE_MODEL_PRESETS, useLiveSession } from './live';
import { DEFAULT_LIVE_SETTINGS } from './types';
import type {
  BoardAnnotations,
  BoardOrientation,
  BriefingReason,
  DemonstrateLineRequest,
  LiveSettings,
  LiveThinkingLevel,
  MoveRecord,
  OpeningInfo,
  PositionBriefing,
  SkillLevel,
  StockfishEval,
  ToolName,
} from './types';

const SETTINGS_STORAGE_KEY = 'tutor2.settings.v1';
const API_KEY_STORAGE_KEY = 'tutor2.apiKey.v1';
const LICHESS_TOKEN_STORAGE_KEY = 'tutor2.lichessToken.v1';

const DEPRECATED_MODELS = new Set([
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-live-2.5-flash-preview',
]);

interface PersistedPreferences {
  storageMode?: LiveSettings['storageMode'];
  voice?: LiveSettings['voice'];
  model?: LiveSettings['model'];
  thinkingLevel?: LiveSettings['thinkingLevel'];
  skillLevel?: LiveSettings['skillLevel'];
  inactivityMinutes?: LiveSettings['inactivityMinutes'];
  explorerRatings?: LiveSettings['explorerRatings'];
}

function safeStorageGet(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore quota/privacy-mode storage errors
  }
}

function safeStorageRemove(storage: Storage | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function loadInitialSettings(): LiveSettings {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_LIVE_SETTINGS };
  }

  let parsed: PersistedPreferences = {};
  const rawPrefs = safeStorageGet(window.localStorage, SETTINGS_STORAGE_KEY);
  if (rawPrefs) {
    try {
      const candidate = JSON.parse(rawPrefs) as unknown;
      if (candidate && typeof candidate === 'object') {
        parsed = candidate as PersistedPreferences;
      }
    } catch {
      // Fall back to defaults on corrupted storage
    }
  }

  const storageMode =
    parsed.storageMode === 'session' || parsed.storageMode === 'local'
      ? parsed.storageMode
      : DEFAULT_LIVE_SETTINGS.storageMode;

  const primaryStorage =
    storageMode === 'session' ? window.sessionStorage : window.localStorage;
  const fallbackStorage =
    storageMode === 'session' ? window.localStorage : window.sessionStorage;

  const apiKey =
    safeStorageGet(primaryStorage, API_KEY_STORAGE_KEY) ??
    safeStorageGet(fallbackStorage, API_KEY_STORAGE_KEY) ??
    '';

  const lichessToken =
    safeStorageGet(primaryStorage, LICHESS_TOKEN_STORAGE_KEY) ??
    safeStorageGet(fallbackStorage, LICHESS_TOKEN_STORAGE_KEY) ??
    '';

  const skillLevel: SkillLevel =
    parsed.skillLevel === 'advanced' || parsed.skillLevel === 'beginner'
      ? parsed.skillLevel
      : DEFAULT_LIVE_SETTINGS.skillLevel;

  const inactivityMinutes =
    typeof parsed.inactivityMinutes === 'number' &&
    Number.isFinite(parsed.inactivityMinutes) &&
    parsed.inactivityMinutes >= 0
      ? parsed.inactivityMinutes
      : DEFAULT_LIVE_SETTINGS.inactivityMinutes;

  const validRatings = new Set([
    'auto',
    '1000-1600',
    '1600-2000',
    '2000-2500',
    'masters',
  ]);
  const explorerRatings =
    typeof parsed.explorerRatings === 'string' &&
    validRatings.has(parsed.explorerRatings)
      ? parsed.explorerRatings
      : DEFAULT_LIVE_SETTINGS.explorerRatings;

  const rawModel = typeof parsed.model === 'string' ? parsed.model.trim() : '';
  const wasDeprecatedModel = Boolean(rawModel && DEPRECATED_MODELS.has(rawModel));
  const model =
    rawModel && !wasDeprecatedModel
      ? rawModel
      : DEFAULT_LIVE_SETTINGS.model;

  const thinkingLevel: LiveThinkingLevel =
    parsed.thinkingLevel === 'LOW' || parsed.thinkingLevel === 'MINIMAL'
      ? parsed.thinkingLevel
      : DEFAULT_LIVE_SETTINGS.thinkingLevel;

  const loaded: LiveSettings = {
    apiKey,
    storageMode,
    voice:
      typeof parsed.voice === 'string' && parsed.voice.trim()
        ? parsed.voice
        : DEFAULT_LIVE_SETTINGS.voice,
    model,
    thinkingLevel,
    skillLevel,
    inactivityMinutes,
    explorerRatings,
    lichessToken,
  };

  if (wasDeprecatedModel) {
    persistSettings(loaded);
  }

  return loaded;
}

function persistSettings(next: LiveSettings): void {
  if (typeof window === 'undefined') return;

  const prefs: PersistedPreferences = {
    storageMode: next.storageMode,
    voice: next.voice,
    model: next.model,
    thinkingLevel: next.thinkingLevel,
    skillLevel: next.skillLevel,
    inactivityMinutes: next.inactivityMinutes,
    explorerRatings: next.explorerRatings,
  };
  safeStorageSet(window.localStorage, SETTINGS_STORAGE_KEY, JSON.stringify(prefs));

  const targetStorage =
    next.storageMode === 'session' ? window.sessionStorage : window.localStorage;
  const otherStorage =
    next.storageMode === 'session' ? window.localStorage : window.sessionStorage;

  // Ensure secrets exist only in the user-chosen storage mode
  safeStorageRemove(otherStorage, API_KEY_STORAGE_KEY);
  safeStorageRemove(otherStorage, LICHESS_TOKEN_STORAGE_KEY);

  if (next.apiKey.trim()) {
    safeStorageSet(targetStorage, API_KEY_STORAGE_KEY, next.apiKey.trim());
  } else {
    safeStorageRemove(targetStorage, API_KEY_STORAGE_KEY);
  }

  if (next.lichessToken.trim()) {
    safeStorageSet(
      targetStorage,
      LICHESS_TOKEN_STORAGE_KEY,
      next.lichessToken.trim(),
    );
  } else {
    safeStorageRemove(targetStorage, LICHESS_TOKEN_STORAGE_KEY);
  }
}

interface BoardSnapshot {
  fen: string;
  history: MoveRecord[];
  currentPly: number;
  lastMove: MoveRecord | null;
  canUndo: boolean;
  canRedo: boolean;
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  opening: OpeningInfo | null;
}

function captureSnapshot(chess: ChessService): BoardSnapshot {
  const status = chess.getGameStatus();
  const opening = openingsDb.isLoaded
    ? openingsDb.lookupHistory(chess.getActiveFens())
    : null;

  return {
    fen: chess.getFen(),
    history: chess.getHistory(),
    currentPly: chess.getPly(),
    lastMove: chess.getLastMove(),
    canUndo: chess.canUndo(),
    canRedo: chess.canRedo(),
    isCheck: status.isCheck,
    isCheckmate: status.isCheckmate,
    isStalemate: status.isStalemate,
    opening,
  };
}

function buildQuickBriefing(
  chess: ChessService,
  skillLevel: SkillLevel,
  options?: {
    reason?: BriefingReason;
    boardOrientation?: BoardOrientation;
  },
): PositionBriefing {
  const activeHistory = chess.getActiveHistory();
  const status = chess.getGameStatus();
  const fen = chess.getFen();

  return createPositionBriefing({
    fen,
    turn: chess.getTurn(),
    ply: chess.getPly(),
    lastMove: chess.getLastMove(),
    historySanDe: activeHistory.map((m) => m.sanDe),
    historySanEn: activeHistory.map((m) => m.sanEn),
    opening: openingsDb.isLoaded
      ? openingsDb.lookupHistory(chess.getActiveFens())
      : null,
    stockfish: null,
    explorerMoves: [],
    traps: trapsDb.isLoaded ? trapsDb.findTraps(fen) : [],
    skillLevel,
    reason: options?.reason,
    boardOrientation: options?.boardOrientation,
    isCheck: status.isCheck,
    isCheckmate: status.isCheckmate,
    isStalemate: status.isStalemate,
    isDraw: status.isDraw,
  });
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[role="dialog"]'))
  );
}

const MODEL_PRESETS: ModelPresetOption[] = GEMINI_LIVE_MODEL_PRESETS.map(
  (preset) => ({
    id: preset.id,
    label: preset.label,
  }),
);

export function App() {
  const chessRef = useRef<ChessService>(new ChessService());
  const [settings, setSettings] = useState<LiveSettings>(loadInitialSettings);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [orientation, setOrientation] = useState<BoardOrientation>('white');
  const [board, setBoard] = useState<BoardSnapshot>(() =>
    captureSnapshot(chessRef.current),
  );
  const [annotations, setAnnotations] = useState<BoardAnnotations>({
    highlights: [],
    arrows: [],
  });
  const [previewAnnotations, setPreviewAnnotations] = useState<BoardAnnotations>({
    highlights: [],
    arrows: [],
  });
  const [demonstration, setDemonstration] =
    useState<DemonstrateLineRequest | null>(null);
  const [inactivityNotice, setInactivityNotice] = useState<string | null>(null);

  const [latestBriefing, setLatestBriefing] = useState<PositionBriefing>(() =>
    buildQuickBriefing(chessRef.current, settings.skillLevel, {
      reason: 'session_start',
      boardOrientation: 'white',
    }),
  );

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const orientationRef = useRef<BoardOrientation>(orientation);
  orientationRef.current = orientation;

  const isPreviewActiveRef = useRef(false);
  const evalByFenRef = useRef<Map<string, StockfishEval>>(new Map());
  const briefingAbortRef = useRef<AbortController | null>(null);
  const sendBoardUpdateRef = useRef<
    ((briefing: PositionBriefing, opts?: { promptTutor?: boolean }) => void) | null
  >(null);
  const sessionStatusRef = useRef<string>('disconnected');
  const isUserSpeakingRef = useRef(false);

  const cacheStockfishEval = useCallback((fen: string, evalResult: StockfishEval) => {
    evalByFenRef.current.set(fen, evalResult);
    if (evalByFenRef.current.size > 120) {
      const firstKey = evalByFenRef.current.keys().next().value;
      if (firstKey) evalByFenRef.current.delete(firstKey);
    }
  }, []);

  const syncBoardFromService = useCallback(() => {
    setBoard(captureSnapshot(chessRef.current));
  }, []);

  /**
   * Computes a full position briefing (ECO + Traps + Stockfish WASM + Lichess Explorer)
   * in the background without blocking the UI and forwards it to Gemini Live.
   */
  const runBackgroundBriefing = useCallback(
    async (options: {
      notifyLive: boolean;
      reason: BriefingReason;
      previousFen?: string | null;
      promptTutor?: boolean;
    }) => {
      briefingAbortRef.current?.abort();
      const controller = new AbortController();
      briefingAbortRef.current = controller;

      const chess = chessRef.current;
      const targetFen = chess.getFen();
      const currentSettings = settingsRef.current;
      const boardOrientation = orientationRef.current;

      // Immediately update the synchronous local briefing so connect() always has fresh context
      const quick = buildQuickBriefing(chess, currentSettings.skillLevel, {
        reason: options.reason,
        boardOrientation,
      });
      setLatestBriefing(quick);

      // M1: while connecting/reconnecting, immediately queue the quick snapshot so
      // setupComplete never flushes a stale pre-move position if it completes before Stockfish.
      if (
        options.notifyLive &&
        (sessionStatusRef.current === 'connecting' ||
          sessionStatusRef.current === 'reconnecting')
      ) {
        sendBoardUpdateRef.current?.(quick, { promptTutor: false });
      }

      const previousEval = options.previousFen
        ? (evalByFenRef.current.get(options.previousFen) ?? null)
        : null;

      try {
        const fullBriefing = await buildPositionBriefing(
          {
            chess,
            openings: openingsDb.isLoaded ? openingsDb : undefined,
            traps: trapsDb.isLoaded ? trapsDb : undefined,
            stockfish: stockfishClient,
            explorer: lichessExplorer,
          },
          {
            skillLevel: currentSettings.skillLevel,
            ratingPreset: currentSettings.explorerRatings,
            lichessToken: currentSettings.lichessToken || undefined,
            previousEval,
            previousFen: options.previousFen ?? undefined,
            onStockfishEval: cacheStockfishEval,
            reason: options.reason,
            boardOrientation,
            signal: controller.signal,
          },
        );

        if (controller.signal.aborted || chessRef.current.getFen() !== targetFen) {
          return;
        }

        if (fullBriefing.stockfish) {
          cacheStockfishEval(targetFen, fullBriefing.stockfish);
        }

        setLatestBriefing(fullBriefing);
        if (fullBriefing.opening) {
          setBoard((prev) =>
            prev.fen === targetFen
              ? { ...prev, opening: fullBriefing.opening }
              : prev,
          );
        }

        // H5 & M1: Always delegate delivery/queuing to GeminiLiveClient (never drop on connecting/reconnecting).
        // Only trigger a tutor response on user moves when the user is not currently speaking.
        if (options.notifyLive) {
          const shouldPrompt =
            Boolean(options.promptTutor) && !isUserSpeakingRef.current;
          sendBoardUpdateRef.current?.(fullBriefing, {
            promptTutor: shouldPrompt,
          });
        }
      } catch {
        // Non-fatal: UI continues smoothly even if engine/network is unavailable
      }
    },
    [cacheStockfishEval],
  );

  // Load local CC0 ECO database and traps.json once on mount
  useEffect(() => {
    let active = true;

    void Promise.allSettled([openingsDb.load(), trapsDb.load()]).then(() => {
      if (!active) return;
      syncBoardFromService();
      void runBackgroundBriefing({
        notifyLive: false,
        reason: 'session_start',
        previousFen: null,
      });
    });

    return () => {
      active = false;
      briefingAbortRef.current?.abort();
    };
  }, [runBackgroundBriefing, syncBoardFromService]);

  /**
   * Non-blocking tool executor passed to Gemini Live.
   * Every call is strictly validated through `ChessService.executeTool`.
   */
  const handleExecuteTool = useCallback(
    (name: ToolName, args: Record<string, unknown>) => {
      const previousFen = chessRef.current.getFen();
      const result = chessRef.current.executeTool(name, args);

      if (result.ok) {
        if (result.demonstration) {
          isPreviewActiveRef.current = true;
          setPreviewAnnotations({ highlights: [], arrows: [] });
          setDemonstration(result.demonstration);
        }

        if (result.playedMove) {
          isPreviewActiveRef.current = false;
          setDemonstration(null);
          setAnnotations({ highlights: [], arrows: [] });
          setPreviewAnnotations({ highlights: [], arrows: [] });
          syncBoardFromService();
          void runBackgroundBriefing({
            notifyLive: true,
            reason: 'tutor_move',
            previousFen,
            promptTutor: false,
          });
        } else if (result.clearAnnotations) {
          if (isPreviewActiveRef.current) {
            setPreviewAnnotations({ highlights: [], arrows: [] });
          } else {
            setAnnotations({ highlights: [], arrows: [] });
          }
        } else if (result.appliedAnnotations) {
          if (isPreviewActiveRef.current) {
            setPreviewAnnotations(result.appliedAnnotations);
          } else {
            setAnnotations(result.appliedAnnotations);
          }
        }
      }

      return result;
    },
    [runBackgroundBriefing, syncBoardFromService],
  );

  const live = useLiveSession({
    settings,
    toolExecutor: handleExecuteTool,
    initialBriefing: latestBriefing,
    onInactivityDisconnect: (minutes) => {
      setInactivityNotice(
        `Gespräch nach ${minutes} Min. Inaktivität automatisch beendet.`,
      );
    },
  });

  sendBoardUpdateRef.current = live.sendBoardUpdate;
  sessionStatusRef.current = live.state.status;
  isUserSpeakingRef.current = live.state.isUserSpeaking;

  // User board actions
  const handleUserMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      const chess = chessRef.current;
      const previousFen = chess.getFen();
      const validPromo =
        promotion === 'q' ||
        promotion === 'r' ||
        promotion === 'b' ||
        promotion === 'n'
          ? promotion
          : undefined;

      const played = chess.playMove({ from, to, promotion: validPromo });
      if (!played) return false;

      chess.clearAnnotations();
      isPreviewActiveRef.current = false;
      setAnnotations({ highlights: [], arrows: [] });
      setPreviewAnnotations({ highlights: [], arrows: [] });
      setDemonstration(null);
      syncBoardFromService();
      void runBackgroundBriefing({
        notifyLive: true,
        reason: 'user_move',
        previousFen,
        promptTutor: true,
      });
      return true;
    },
    [runBackgroundBriefing, syncBoardFromService],
  );

  const handleSelectPly = useCallback(
    (ply: number) => {
      const chess = chessRef.current;
      if (!chess.jumpToPly(ply)) return;

      chess.clearAnnotations();
      isPreviewActiveRef.current = false;
      setAnnotations({ highlights: [], arrows: [] });
      setPreviewAnnotations({ highlights: [], arrows: [] });
      setDemonstration(null);
      syncBoardFromService();
      void runBackgroundBriefing({
        notifyLive: true,
        reason: 'navigate',
        previousFen: null,
        promptTutor: false,
      });
    },
    [runBackgroundBriefing, syncBoardFromService],
  );

  const handleBack = useCallback(() => {
    const chess = chessRef.current;
    if (!chess.undo()) return;

    chess.clearAnnotations();
    isPreviewActiveRef.current = false;
    setAnnotations({ highlights: [], arrows: [] });
    setPreviewAnnotations({ highlights: [], arrows: [] });
    setDemonstration(null);
    syncBoardFromService();
    void runBackgroundBriefing({
      notifyLive: true,
      reason: 'navigate',
      previousFen: null,
      promptTutor: false,
    });
  }, [runBackgroundBriefing, syncBoardFromService]);

  const handleForward = useCallback(() => {
    const chess = chessRef.current;
    if (!chess.redo()) return;

    chess.clearAnnotations();
    isPreviewActiveRef.current = false;
    setAnnotations({ highlights: [], arrows: [] });
    setPreviewAnnotations({ highlights: [], arrows: [] });
    setDemonstration(null);
    syncBoardFromService();
    void runBackgroundBriefing({
      notifyLive: true,
      reason: 'navigate',
      previousFen: null,
      promptTutor: false,
    });
  }, [runBackgroundBriefing, syncBoardFromService]);

  const handleReset = useCallback(() => {
    const chess = chessRef.current;
    chess.reset();
    isPreviewActiveRef.current = false;
    setAnnotations({ highlights: [], arrows: [] });
    setPreviewAnnotations({ highlights: [], arrows: [] });
    setDemonstration(null);
    syncBoardFromService();
    void runBackgroundBriefing({
      notifyLive: true,
      reason: 'reset',
      previousFen: null,
      promptTutor: false,
    });
  }, [runBackgroundBriefing, syncBoardFromService]);

  const handleFlipOrientation = useCallback(() => {
    const next: BoardOrientation =
      orientationRef.current === 'white' ? 'black' : 'white';
    orientationRef.current = next;
    setOrientation(next);
    void runBackgroundBriefing({
      notifyLive: true,
      reason: 'navigate',
      previousFen: null,
      promptTutor: false,
    });
  }, [runBackgroundBriefing]);

  const getLegalTargets = useCallback((square: string): string[] => {
    return chessRef.current.getLegalMoves(square).map((m) => m.to);
  }, []);

  const handleDemonstrationEnd = useCallback(() => {
    isPreviewActiveRef.current = false;
    setDemonstration(null);
    setPreviewAnnotations({ highlights: [], arrows: [] });
  }, []);

  // Keyboard navigation for history (ArrowLeft / ArrowRight)
  useEffect(() => {
    if (isSettingsOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      if (event.key === 'ArrowLeft') {
        if (chessRef.current.canUndo()) {
          event.preventDefault();
          handleBack();
        }
      } else if (event.key === 'ArrowRight') {
        if (chessRef.current.canRedo()) {
          event.preventDefault();
          handleForward();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSettingsOpen, handleBack, handleForward]);

  // Settings & Live session actions
  const handleStartSession = useCallback(() => {
    setInactivityNotice(null);
    if (!settingsRef.current.apiKey.trim()) {
      setIsSettingsOpen(true);
      return;
    }
    void live.connect();
  }, [live]);

  const handleStopSession = useCallback(() => {
    setInactivityNotice(null);
    void live.disconnect();
  }, [live]);

  const handleSkillLevelChange = useCallback(
    (skillLevel: SkillLevel) => {
      if (settingsRef.current.skillLevel === skillLevel) return;
      const next: LiveSettings = { ...settingsRef.current, skillLevel };
      settingsRef.current = next;
      persistSettings(next);
      setSettings(next);
      void runBackgroundBriefing({
        notifyLive: false,
        reason: 'skill_change',
        previousFen: null,
      });
    },
    [runBackgroundBriefing],
  );

  const handleSaveSettings = useCallback(
    (nextSettings: LiveSettings) => {
      settingsRef.current = nextSettings;
      persistSettings(nextSettings);
      setSettings(nextSettings);
      setIsSettingsOpen(false);
      setInactivityNotice(null);
      live.clearError();
      void runBackgroundBriefing({
        notifyLive: false,
        reason: 'skill_change',
        previousFen: null,
      });
    },
    [live, runBackgroundBriefing],
  );

  const sessionForUi = useMemo(
    () =>
      inactivityNotice && !live.state.error
        ? { ...live.state, error: inactivityNotice }
        : live.state,
    [live.state, inactivityNotice],
  );

  const hasApiKey = Boolean(settings.apiKey.trim());
  const isSessionActive =
    live.state.status === 'connected' ||
    live.state.status === 'connecting' ||
    live.state.status === 'reconnecting';

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[#262421] text-[#e5e2dc] flex items-center justify-center p-4 lg:p-6">
      <main className="w-full max-w-[1100px] lg:h-full min-h-0 flex flex-col lg:flex-row items-center lg:items-stretch justify-center gap-5 lg:gap-6">
        {/* Left: Lichess Chessboard + Opening Header + Playback Bar */}
        <div className="flex-1 w-full min-w-0 min-h-0 flex items-center justify-center">
          <ChessBoardView
            fen={board.fen}
            orientation={orientation}
            opening={board.opening}
            lastMove={board.lastMove}
            annotations={annotations}
            previewAnnotations={previewAnnotations}
            demonstration={demonstration}
            onMove={handleUserMove}
            getLegalTargets={getLegalTargets}
            onDemonstrationEnd={handleDemonstrationEnd}
            onReset={handleReset}
            onBack={handleBack}
            onForward={handleForward}
            onFlipOrientation={handleFlipOrientation}
            canGoBack={board.canUndo}
            canGoForward={board.canRedo}
            canReset={board.history.length > 0}
            isCheck={board.isCheck}
            isCheckmate={board.isCheckmate}
            isStalemate={board.isStalemate}
          />
        </div>

        {/* Right: Calm Sidebar (Voice Controls -> Niveau -> German Move List -> Settings) */}
        <div className="w-full max-w-[640px] lg:max-w-none lg:w-[340px] xl:w-[360px] shrink-0 min-h-[420px] lg:min-h-0 lg:h-[min(740px,calc(100vh-48px))] lg:self-center">
          <VoiceControls
            session={sessionForUi}
            skillLevel={settings.skillLevel}
            hasApiKey={hasApiKey}
            isModalOpen={isSettingsOpen}
            onStartSession={handleStartSession}
            onStopSession={handleStopSession}
            onToggleMicMute={live.toggleMicMute}
            onToggleTutorMute={live.toggleTutorMute}
            onSkillLevelChange={handleSkillLevelChange}
            onOpenSettings={() => setIsSettingsOpen(true)}
          >
            <MoveList
              moves={board.history}
              currentPly={board.currentPly}
              onSelectPly={handleSelectPly}
            />
          </VoiceControls>
        </div>
      </main>

      <SettingsModal
        isOpen={isSettingsOpen}
        settings={settings}
        isSessionActive={isSessionActive}
        onSave={handleSaveSettings}
        onClose={() => setIsSettingsOpen(false)}
        modelPresets={MODEL_PRESETS}
      />
    </div>
  );
}

export default App;
