import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChessService,
  buildDefaultSessionName,
  buildPositionBriefing,
  createPositionBriefing,
  deleteSavedSession,
  fetchLichessGame,
  lichessExplorer,
  loadSavedSessions,
  openingsDb,
  saveSession,
  stockfishClient,
  trapsDb,
} from './chess';
import {
  ChessBoardView,
  LichessImportModal,
  MoveList,
  SavedSessionsModal,
  SettingsModal,
  VoiceControls,
} from './components';
import type { ModelPresetOption, MoveAnnotationBadge } from './components';
import { GEMINI_LIVE_MODEL_PRESETS, useLiveSession } from './live';
import { DEFAULT_LIVE_SETTINGS } from './types';
import type {
  BoardAnnotations,
  BoardOrientation,
  BriefingReason,
  DemonstrateLineRequest,
  LiveSettings,
  LiveThinkingLevel,
  LoadedLichessGame,
  MoveRecord,
  OpeningInfo,
  PositionBriefing,
  SavedSession,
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
  lichessUsername?: LiveSettings['lichessUsername'];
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
    lichessUsername:
      typeof parsed.lichessUsername === 'string'
        ? parsed.lichessUsername.trim()
        : DEFAULT_LIVE_SETTINGS.lichessUsername,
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
    lichessUsername: next.lichessUsername.trim(),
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

interface SideLineState {
  /** First 0-based ply where `history` diverges from `lichessGame.movesEn` (or `movesEn.length` if extended past end). */
  branchPly: number | undefined;
  /** True only when the currently viewed ply is strictly past `branchPly` (R7). */
  isExploringSideLine: boolean;
}

/**
 * Purely derives the Ausprobier-Modus branch point from the real move history vs.
 * the loaded Lichess game (R7), so stepping back before the branch immediately
 * restores Lichess analysis & glyphs and re-branching earlier updates the branch point.
 */
function deriveSideLineState(
  history: readonly MoveRecord[],
  currentPly: number,
  lichessGame: LoadedLichessGame | null,
): SideLineState {
  if (!lichessGame) {
    return { branchPly: undefined, isExploringSideLine: false };
  }

  const origMoves = lichessGame.movesEn;
  const minLen = Math.min(history.length, origMoves.length);
  let branchPly: number | undefined;

  for (let i = 0; i < minLen; i += 1) {
    if (history[i].sanEn !== origMoves[i]) {
      branchPly = i;
      break;
    }
  }

  if (branchPly === undefined && history.length > origMoves.length) {
    branchPly = origMoves.length;
  }

  return {
    branchPly,
    isExploringSideLine: branchPly !== undefined && currentPly > branchPly,
  };
}

function buildQuickBriefing(
  chess: ChessService,
  skillLevel: SkillLevel,
  options?: {
    reason?: BriefingReason;
    boardOrientation?: BoardOrientation;
    lichessGame?: LoadedLichessGame | null;
    isExploringSideLine?: boolean;
    sideLineBranchPly?: number;
    stockfish?: StockfishEval | null;
  },
): PositionBriefing {
  const activeHistory = chess.getActiveHistory();
  const status = chess.getGameStatus();
  const fen = chess.getFen();
  const ply = chess.getPly();
  const lichessGame = options?.lichessGame ?? undefined;
  const isExploringSideLine = Boolean(options?.isExploringSideLine);
  const currentLichessAnalysis =
    lichessGame && !isExploringSideLine ? lichessGame.analysis[ply] : undefined;

  return createPositionBriefing({
    fen,
    turn: chess.getTurn(),
    ply,
    lastMove: chess.getLastMove(),
    historySanDe: activeHistory.map((m) => m.sanDe),
    historySanEn: activeHistory.map((m) => m.sanEn),
    opening: openingsDb.isLoaded
      ? openingsDb.lookupHistory(chess.getActiveFens())
      : null,
    stockfish: options?.stockfish ?? null,
    explorerMoves: [],
    traps: trapsDb.isLoaded ? trapsDb.findTraps(fen) : [],
    skillLevel,
    reason: options?.reason,
    boardOrientation: options?.boardOrientation,
    lichessGame,
    currentLichessAnalysis,
    isExploringSideLine: isExploringSideLine || undefined,
    sideLineBranchPly: isExploringSideLine ? options?.sideLineBranchPly : undefined,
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

  // Saved sessions & Lichess import state
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() =>
    loadSavedSessions(),
  );
  const [sessionModalMode, setSessionModalMode] = useState<
    'save' | 'load' | null
  >(null);
  const [saveSessionError, setSaveSessionError] = useState<string | null>(null);
  const [isLichessModalOpen, setIsLichessModalOpen] = useState(false);
  const [isLichessLoading, setIsLichessLoading] = useState(false);
  const [lichessError, setLichessError] = useState<string | null>(null);

  // Loaded Lichess game (side-line state is purely derived in R7)
  const [loadedLichessGame, setLoadedLichessGame] =
    useState<LoadedLichessGame | null>(null);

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

  const loadedLichessGameRef = useRef<LoadedLichessGame | null>(
    loadedLichessGame,
  );
  loadedLichessGameRef.current = loadedLichessGame;

  const isPreviewActiveRef = useRef(false);
  const evalByFenRef = useRef<Map<string, StockfishEval>>(new Map());
  const briefingAbortRef = useRef<AbortController | null>(null);
  const lichessAbortRef = useRef<AbortController | null>(null);
  const pendingUnsentBriefingRef = useRef<{
    fen: string;
    reason: BriefingReason;
    previousFen: string | null;
    promptTutor: boolean;
  } | null>(null);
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
      const chess = chessRef.current;
      const targetFen = chess.getFen();

      // R8: If a silent follow-up action (skill change / settings save) interrupts an
      // in-flight user move or game load before its briefing was sent, preserve its
      // notifyLive/reason/promptTutor so the move is never swallowed.
      let effectiveNotifyLive = options.notifyLive;
      let effectiveReason = options.reason;
      let effectivePreviousFen = options.previousFen ?? null;
      let effectivePromptTutor = Boolean(options.promptTutor);

      const pending = pendingUnsentBriefingRef.current;
      if (
        !effectiveNotifyLive &&
        pending &&
        pending.fen === targetFen
      ) {
        effectiveNotifyLive = true;
        effectiveReason = pending.reason;
        effectivePreviousFen = pending.previousFen;
        effectivePromptTutor = pending.promptTutor;
      }

      // S1 & R8: track every unsent live briefing (including silent ones like navigate,
      // reset, load_session, restore_game, tutor_move) so a quick skill/settings change
      // never swallows it, while preserving its exact promptTutor flag.
      if (effectiveNotifyLive) {
        pendingUnsentBriefingRef.current = {
          fen: targetFen,
          reason: effectiveReason,
          previousFen: effectivePreviousFen,
          promptTutor: effectivePromptTutor,
        };
      }

      briefingAbortRef.current?.abort();
      const controller = new AbortController();
      briefingAbortRef.current = controller;

      const currentSettings = settingsRef.current;
      const boardOrientation = orientationRef.current;
      const activeLichessGame = loadedLichessGameRef.current;
      const derivedSideLine = deriveSideLineState(
        chess.getHistory(),
        chess.getPly(),
        activeLichessGame,
      );

      // Immediately update the synchronous local briefing so connect() always has fresh context
      const quick = buildQuickBriefing(chess, currentSettings.skillLevel, {
        reason: effectiveReason,
        boardOrientation,
        lichessGame: activeLichessGame,
        isExploringSideLine: derivedSideLine.isExploringSideLine,
        sideLineBranchPly: derivedSideLine.branchPly,
      });
      setLatestBriefing(quick);

      // M1: while connecting/reconnecting, immediately queue the quick snapshot so
      // setupComplete never flushes a stale pre-move position if it completes before Stockfish.
      if (
        effectiveNotifyLive &&
        (sessionStatusRef.current === 'connecting' ||
          sessionStatusRef.current === 'reconnecting')
      ) {
        sendBoardUpdateRef.current?.(quick, { promptTutor: false });
      }

      const previousEval = effectivePreviousFen
        ? (evalByFenRef.current.get(effectivePreviousFen) ?? null)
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
            previousFen: effectivePreviousFen ?? undefined,
            onStockfishEval: cacheStockfishEval,
            reason: effectiveReason,
            boardOrientation: orientationRef.current,
            lichessGame: activeLichessGame ?? undefined,
            isExploringSideLine: derivedSideLine.isExploringSideLine || undefined,
            sideLineBranchPly: derivedSideLine.isExploringSideLine
              ? derivedSideLine.branchPly
              : undefined,
            signal: controller.signal,
          },
        );

        if (controller.signal.aborted || chessRef.current.getFen() !== targetFen) {
          return;
        }

        if (fullBriefing.stockfish) {
          cacheStockfishEval(targetFen, fullBriefing.stockfish);
        }

        // If user flipped the board while Stockfish was running, stamp the latest orientation
        const finalBriefing =
          fullBriefing.boardOrientation !== orientationRef.current
            ? createPositionBriefing({
                ...fullBriefing,
                boardOrientation: orientationRef.current,
              })
            : fullBriefing;

        setLatestBriefing(finalBriefing);
        if (finalBriefing.opening) {
          setBoard((prev) =>
            prev.fen === targetFen
              ? { ...prev, opening: finalBriefing.opening }
              : prev,
          );
        }

        // H5 & M1: Always delegate delivery/queuing to GeminiLiveClient (never drop on connecting/reconnecting).
        // Only trigger a tutor response on user moves / Lichess game loads when user is not currently speaking.
        if (effectiveNotifyLive) {
          if (pendingUnsentBriefingRef.current?.fen === targetFen) {
            pendingUnsentBriefingRef.current = null;
          }
          const shouldPrompt =
            effectivePromptTutor && !isUserSpeakingRef.current;
          sendBoardUpdateRef.current?.(finalBriefing, {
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
      lichessAbortRef.current?.abort();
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
          // S3: ChessService already cleared stale real-board annotations on demonstrate_line;
          // mirror that in React state so they do not reappear when the preview ends.
          setAnnotations({ highlights: [], arrows: [] });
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

  // R9: Ensure connecting to a Live session after browsing a loaded Lichess game
  // still includes the game's turning points (reason: 'session_start').
  const initialBriefingForLive = useMemo(() => {
    if (
      latestBriefing.lichessGame &&
      latestBriefing.reason !== 'session_start' &&
      latestBriefing.reason !== 'load_lichess_game'
    ) {
      return createPositionBriefing({
        ...latestBriefing,
        reason: 'session_start',
      });
    }
    return latestBriefing;
  }, [latestBriefing]);

  const live = useLiveSession({
    settings,
    toolExecutor: handleExecuteTool,
    initialBriefing: initialBriefingForLive,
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
    loadedLichessGameRef.current = null;
    setLoadedLichessGame(null);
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

  const handleRestoreOriginalGame = useCallback(() => {
    const game = loadedLichessGameRef.current;
    if (!game) return;

    const chess = chessRef.current;
    const { branchPly } = deriveSideLineState(
      chess.getHistory(),
      chess.getPly(),
      game,
    );
    const targetPly =
      branchPly !== undefined
        ? Math.min(branchPly, game.movesEn.length)
        : game.movesEn.length > 0
          ? 1
          : 0;

    chess.loadMoves(game.movesEn, targetPly);
    isPreviewActiveRef.current = false;
    setAnnotations({ highlights: [], arrows: [] });
    setPreviewAnnotations({ highlights: [], arrows: [] });
    setDemonstration(null);
    syncBoardFromService();
    void runBackgroundBriefing({
      notifyLive: true,
      reason: 'restore_game',
      previousFen: null,
      promptTutor: false,
    });
  }, [runBackgroundBriefing, syncBoardFromService]);

  const handleSaveSession = useCallback((name: string): boolean => {
    const chess = chessRef.current;
    const historyMovesEn = chess.getHistory().map((m) => m.sanEn);
    const openingLabel = openingsDb.isLoaded
      ? openingsDb.lookupHistory(chess.getActiveFens())?.nameDe
      : undefined;

    // R11: Always preserve loadedLichessGame (even during Ausprobier-Modus) —
    // R7 derives the exact branch point automatically on load.
    try {
      saveSession({
        name,
        movesEn: historyMovesEn,
        currentPly: chess.getPly(),
        boardOrientation: orientationRef.current,
        openingLabel,
        lichessGame: loadedLichessGameRef.current ?? undefined,
      });
      setSavedSessions(loadSavedSessions());
      setSaveSessionError(null);
      setSessionModalMode(null);
      return true;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Speichern fehlgeschlagen: Der Browser-Speicher ist voll oder blockiert.';
      setSaveSessionError(message);
      return false;
    }
  }, []);

  const handleLoadSession = useCallback(
    (session: SavedSession) => {
      const chess = chessRef.current;
      chess.loadMoves(session.movesEn, session.currentPly);

      orientationRef.current = session.boardOrientation;
      setOrientation(session.boardOrientation);

      const nextLichess = session.lichessGame ?? null;
      loadedLichessGameRef.current = nextLichess;
      setLoadedLichessGame(nextLichess);

      isPreviewActiveRef.current = false;
      setAnnotations({ highlights: [], arrows: [] });
      setPreviewAnnotations({ highlights: [], arrows: [] });
      setDemonstration(null);
      setSaveSessionError(null);
      setSessionModalMode(null);
      syncBoardFromService();
      void runBackgroundBriefing({
        notifyLive: true,
        reason: 'load_session',
        previousFen: null,
        promptTutor: false,
      });
    },
    [runBackgroundBriefing, syncBoardFromService],
  );

  const handleDeleteSession = useCallback((sessionId: string) => {
    const next = deleteSavedSession(sessionId);
    setSavedSessions(next);
    if (next.length === 0) {
      setSessionModalMode(null);
    }
  }, []);

  const handleCancelLichessImport = useCallback(() => {
    lichessAbortRef.current?.abort();
    lichessAbortRef.current = null;
    setIsLichessLoading(false);
    setLichessError(null);
    setIsLichessModalOpen(false);
  }, []);

  const handleImportLichessGame = useCallback(
    async (url: string) => {
      lichessAbortRef.current?.abort();
      const controller = new AbortController();
      lichessAbortRef.current = controller;

      setIsLichessLoading(true);
      setLichessError(null);
      try {
        const game = await fetchLichessGame(url, {
          lichessUsername: settingsRef.current.lichessUsername || undefined,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        const chess = chessRef.current;
        // R12: Honor URL `#ply` hash when present, otherwise start at Zug 1 (ply 1)
        const startPly =
          game.initialPly !== undefined
            ? game.initialPly
            : game.movesEn.length > 0
              ? 1
              : 0;
        chess.loadMoves(game.movesEn, startPly);

        orientationRef.current = game.initialOrientation;
        setOrientation(game.initialOrientation);

        loadedLichessGameRef.current = game;
        setLoadedLichessGame(game);

        isPreviewActiveRef.current = false;
        setAnnotations({ highlights: [], arrows: [] });
        setPreviewAnnotations({ highlights: [], arrows: [] });
        setDemonstration(null);
        setIsLichessModalOpen(false);
        syncBoardFromService();
        // R9: Prompt tutor once when a Lichess game is loaded during an active session
        void runBackgroundBriefing({
          notifyLive: true,
          reason: 'load_lichess_game',
          previousFen: null,
          promptTutor: true,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Die Lichess-Partie konnte nicht geladen werden.';
        setLichessError(message);
      } finally {
        if (lichessAbortRef.current === controller) {
          lichessAbortRef.current = null;
          setIsLichessLoading(false);
        }
      }
    },
    [runBackgroundBriefing, syncBoardFromService],
  );

  // R8: Flipping the board sends a lightweight 'flip_board' context update without
  // cancelling any in-flight Stockfish move briefing.
  const handleFlipOrientation = useCallback(() => {
    const next: BoardOrientation =
      orientationRef.current === 'white' ? 'black' : 'white';
    orientationRef.current = next;
    setOrientation(next);

    const chess = chessRef.current;
    const activeLichess = loadedLichessGameRef.current;
    const derived = deriveSideLineState(
      chess.getHistory(),
      chess.getPly(),
      activeLichess,
    );
    const quick = buildQuickBriefing(chess, settingsRef.current.skillLevel, {
      reason: 'flip_board',
      boardOrientation: next,
      lichessGame: activeLichess,
      isExploringSideLine: derived.isExploringSideLine,
      sideLineBranchPly: derived.branchPly,
      stockfish: evalByFenRef.current.get(chess.getFen()) ?? null,
    });
    setLatestBriefing(quick);

    if (!pendingUnsentBriefingRef.current) {
      sendBoardUpdateRef.current?.(quick, { promptTutor: false });
    }
  }, []);

  const getLegalTargets = useCallback((square: string): string[] => {
    return chessRef.current.getLegalMoves(square).map((m) => m.to);
  }, []);

  const handleDemonstrationEnd = useCallback(() => {
    // S3: Clear preview annotations in ChessService too so highlights/arrows drawn during
    // the preview never resurface on the next real-board draw_arrows/highlight_squares call.
    chessRef.current.clearAnnotations();
    isPreviewActiveRef.current = false;
    setDemonstration(null);
    setPreviewAnnotations({ highlights: [], arrows: [] });
  }, []);

  const isAnyModalOpen =
    isSettingsOpen || sessionModalMode !== null || isLichessModalOpen;

  // Keyboard navigation for history (ArrowLeft / ArrowRight)
  useEffect(() => {
    if (isAnyModalOpen) return;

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
  }, [isAnyModalOpen, handleBack, handleForward]);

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

  // R7: Derive side-line state purely from current history vs loaded Lichess game
  const sideLineState = useMemo(
    () => deriveSideLineState(board.history, board.currentPly, loadedLichessGame),
    [board.history, board.currentPly, loadedLichessGame],
  );
  const { isExploringSideLine, branchPly: sideLineBranchPly } = sideLineState;

  const moveAnnotations = useMemo<
    Record<number, MoveAnnotationBadge> | undefined
  >(() => {
    if (!loadedLichessGame) return undefined;
    const map: Record<number, MoveAnnotationBadge> = {};
    for (const entry of Object.values(loadedLichessGame.analysis)) {
      if (!entry.judgment) continue;
      if (sideLineBranchPly !== undefined && entry.ply > sideLineBranchPly) {
        continue;
      }
      map[entry.ply] = {
        glyph: entry.judgment.glyph,
        name: entry.judgment.name,
      };
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }, [loadedLichessGame, sideLineBranchPly]);

  const defaultSaveSessionName = useMemo(
    () =>
      buildDefaultSessionName(
        board.opening?.nameDe ?? null,
        board.currentPly,
        isExploringSideLine ? null : loadedLichessGame,
      ),
    [board.opening?.nameDe, board.currentPly, isExploringSideLine, loadedLichessGame],
  );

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
            canReset={board.history.length > 0 || loadedLichessGame !== null}
            isCheck={board.isCheck}
            isCheckmate={board.isCheckmate}
            isStalemate={board.isStalemate}
            savedSessionsCount={savedSessions.length}
            onOpenSaveSession={() => {
              setSaveSessionError(null);
              setSessionModalMode('save');
            }}
            onOpenLoadSession={() => {
              setSaveSessionError(null);
              setSessionModalMode('load');
            }}
            onOpenLichessImport={() => {
              setLichessError(null);
              setIsLichessModalOpen(true);
            }}
            loadedLichessGame={loadedLichessGame}
            isExploringSideLine={isExploringSideLine}
            sideLineBranchPly={sideLineBranchPly}
            onRestoreOriginalGame={handleRestoreOriginalGame}
          />
        </div>

        {/* Right: Calm Sidebar (Voice Controls -> Niveau -> German Move List -> Settings) */}
        <div className="w-full max-w-[640px] lg:max-w-none lg:w-[340px] xl:w-[360px] shrink-0 min-h-[420px] lg:min-h-0 lg:h-[min(740px,calc(100vh-48px))] lg:self-center">
          <VoiceControls
            session={sessionForUi}
            skillLevel={settings.skillLevel}
            hasApiKey={hasApiKey}
            isModalOpen={isAnyModalOpen}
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
              moveAnnotations={moveAnnotations}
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

      <SavedSessionsModal
        isOpen={sessionModalMode !== null}
        mode={sessionModalMode ?? 'load'}
        sessions={savedSessions}
        defaultName={defaultSaveSessionName}
        saveError={saveSessionError}
        onSaveSession={handleSaveSession}
        onLoadSession={handleLoadSession}
        onDeleteSession={handleDeleteSession}
        onClose={() => {
          setSaveSessionError(null);
          setSessionModalMode(null);
        }}
      />

      <LichessImportModal
        isOpen={isLichessModalOpen}
        isLoading={isLichessLoading}
        error={lichessError}
        onImport={handleImportLichessGame}
        onCancel={handleCancelLichessImport}
        onClose={handleCancelLichessImport}
      />
    </div>
  );
}

export default App;
