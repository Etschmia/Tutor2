import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Chess } from 'chess.js';
import type { Square } from 'chess.js';
import { Chessboard } from 'react-chessboard';
import type { Arrow, ChessboardOptions, PieceDropHandlerArgs, SquareHandlerArgs } from 'react-chessboard';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Eye,
  FolderOpen,
  GitBranch,
  Globe,
  RefreshCw,
  RotateCcw,
  Undo2,
} from 'lucide-react';
import type {
  BoardAnnotations,
  BoardOrientation,
  DemonstrateLineRequest,
  HighlightColor,
  LoadedLichessGame,
  MoveRecord,
  OpeningInfo,
} from '../types';

export interface ChessBoardViewProps {
  /** Real current board position in FEN */
  fen: string;
  /** Board perspective ('white' | 'black') */
  orientation: BoardOrientation;
  /** Current recognized opening (displayed in header) */
  opening: OpeningInfo | null;
  /** Last played move at the current ply (for subtle last-move highlight) */
  lastMove?: MoveRecord | null;
  /** Tutor board annotations for the real position: square highlights & arrows */
  annotations: BoardAnnotations;
  /** Optional annotations scoped specifically to an active demonstration preview */
  previewAnnotations?: BoardAnnotations;
  /** Active animated variant demonstration from `demonstrate_line` tool */
  demonstration?: DemonstrateLineRequest | null;
  /** Called when user plays a move via drag-and-drop or click-to-move */
  onMove: (from: string, to: string, promotion?: string) => boolean;
  /** Optional custom legal target square lookup (falls back to local chess.js) */
  getLegalTargets?: (square: string) => string[];
  /** Called when a demonstration finishes auto-returning or is dismissed by click */
  onDemonstrationEnd?: () => void;
  /** Bottom bar controls */
  onReset: () => void;
  onBack: () => void;
  onForward: () => void;
  onFlipOrientation: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  canReset?: boolean;
  /** Subtle position status badges in the header */
  isCheck?: boolean;
  isCheckmate?: boolean;
  isStalemate?: boolean;
  /** Saved sessions & Lichess import controls */
  savedSessionsCount?: number;
  onOpenSaveSession?: () => void;
  onOpenLoadSession?: () => void;
  onOpenLichessImport?: () => void;
  /** Loaded Lichess game review & temporary side-line exploration state */
  loadedLichessGame?: LoadedLichessGame | null;
  isExploringSideLine?: boolean;
  sideLineBranchPly?: number;
  onRestoreOriginalGame?: () => void;
}

const HIGHLIGHT_STYLES: Record<HighlightColor, CSSProperties> = {
  green: {
    backgroundColor: 'rgba(118, 150, 86, 0.62)',
    boxShadow: 'inset 0 0 0 2px rgba(132, 166, 98, 0.95)',
  },
  red: {
    backgroundColor: 'rgba(214, 69, 69, 0.58)',
    boxShadow: 'inset 0 0 0 2px rgba(214, 69, 69, 0.95)',
  },
  yellow: {
    backgroundColor: 'rgba(212, 175, 55, 0.56)',
    boxShadow: 'inset 0 0 0 2px rgba(212, 175, 55, 0.95)',
  },
};

const ARROW_COLORS: Record<HighlightColor, string> = {
  green: 'rgba(118, 150, 86, 0.88)',
  red: 'rgba(214, 69, 69, 0.88)',
  yellow: 'rgba(212, 175, 55, 0.92)',
};

const LIGHT_SQUARE_STYLE: CSSProperties = {
  backgroundColor: '#f0d9b5',
};

const DARK_SQUARE_STYLE: CSSProperties = {
  backgroundColor: '#b58863',
};

const DARK_NOTATION_STYLE: CSSProperties = {
  color: '#f0d9b5',
  fontWeight: 700,
  fontSize: '11px',
};

const LIGHT_NOTATION_STYLE: CSSProperties = {
  color: '#b58863',
  fontWeight: 700,
  fontSize: '11px',
};

const BOARD_STYLE: CSSProperties = {
  borderRadius: '6px',
  overflow: 'hidden',
  boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
};

const EMPTY_ANNOTATIONS: BoardAnnotations = {
  highlights: [],
  arrows: [],
};

const PROMOTION_CHOICES: ReadonlyArray<{
  piece: 'q' | 'r' | 'b' | 'n';
  label: string;
  symbolWhite: string;
  symbolBlack: string;
}> = [
  { piece: 'q', label: 'Dame', symbolWhite: '♕', symbolBlack: '♛' },
  { piece: 'r', label: 'Turm', symbolWhite: '♖', symbolBlack: '♜' },
  { piece: 'b', label: 'Läufer', symbolWhite: '♗', symbolBlack: '♝' },
  { piece: 'n', label: 'Springer', symbolWhite: '♘', symbolBlack: '♞' },
];

const DEFAULT_DEMO_STEP_DELAY_MS = 900;
const DEMO_START_DELAY_MS = 280;
const DEMO_END_HOLD_MS = 1500;

interface PreviewState {
  demoId: string;
  stepIndex: number; // -1 = startFen, 0..fens.length-1 = move steps
  displayFen: string;
}

interface PendingPromotion {
  from: string;
  to: string;
  color: 'w' | 'b';
  fen: string;
}

function formatOpeningTitle(opening: OpeningInfo | null, hasLastMove: boolean): string {
  if (!opening) {
    return hasLastMove ? 'Freie Stellung' : 'Grundstellung';
  }
  const raw = (opening.nameDe || opening.nameEn || '').trim();
  if (!raw) {
    return hasLastMove ? 'Freie Stellung' : 'Grundstellung';
  }
  return raw.replace(/:\s+/, ' · ');
}

function isPromotionCandidate(pieceType: string | undefined, targetSquare: string): boolean {
  if (!pieceType || pieceType[1] !== 'P') return false;
  const rank = targetSquare[1];
  return (pieceType[0] === 'w' && rank === '8') || (pieceType[0] === 'b' && rank === '1');
}

export function ChessBoardView({
  fen,
  orientation,
  opening,
  lastMove = null,
  annotations,
  previewAnnotations,
  demonstration = null,
  onMove,
  getLegalTargets,
  onDemonstrationEnd,
  onReset,
  onBack,
  onForward,
  onFlipOrientation,
  canGoBack,
  canGoForward,
  canReset,
  isCheck = false,
  isCheckmate = false,
  isStalemate = false,
  savedSessionsCount = 0,
  onOpenSaveSession,
  onOpenLoadSession,
  onOpenLichessImport,
  loadedLichessGame = null,
  isExploringSideLine = false,
  sideLineBranchPly,
  onRestoreOriginalGame,
}: ChessBoardViewProps) {
  const [selection, setSelection] = useState<{ square: string; fen: string } | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotion | null>(null);

  const timersRef = useRef<number[]>([]);
  const activeDemoIdRef = useRef<string | null>(null);
  const onDemoEndRef = useRef(onDemonstrationEnd);
  onDemoEndRef.current = onDemonstrationEnd;

  const clearPreviewTimers = useCallback(() => {
    for (const timerId of timersRef.current) {
      window.clearTimeout(timerId);
    }
    timersRef.current = [];
  }, []);

  const exitPreview = useCallback(
    (notifyParent: boolean) => {
      clearPreviewTimers();
      const wasActive = activeDemoIdRef.current !== null;
      activeDemoIdRef.current = null;
      setPreview(null);
      if (notifyParent && wasActive) {
        onDemoEndRef.current?.();
      }
    },
    [clearPreviewTimers],
  );

  // Run animated demonstration sequence whenever a new demonstration request arrives
  useEffect(() => {
    clearPreviewTimers();

    if (!demonstration || demonstration.fens.length === 0) {
      activeDemoIdRef.current = null;
      setPreview(null);
      return;
    }

    const stepDelay = Math.max(250, demonstration.stepDelayMs ?? DEFAULT_DEMO_STEP_DELAY_MS);
    const totalSteps = demonstration.fens.length;

    activeDemoIdRef.current = demonstration.id;
    setPreview({
      demoId: demonstration.id,
      stepIndex: -1,
      displayFen: demonstration.startFen || fen,
    });

    for (let i = 0; i < totalSteps; i += 1) {
      const targetFen = demonstration.fens[i];
      const delay = DEMO_START_DELAY_MS + i * stepDelay;
      const timerId = window.setTimeout(() => {
        setPreview({
          demoId: demonstration.id,
          stepIndex: i,
          displayFen: targetFen,
        });
      }, delay);
      timersRef.current.push(timerId);
    }

    if (demonstration.returnToCurrent !== false) {
      const endDelay =
        DEMO_START_DELAY_MS + (totalSteps - 1) * stepDelay + Math.max(stepDelay, DEMO_END_HOLD_MS);
      const endTimerId = window.setTimeout(() => {
        if (activeDemoIdRef.current === demonstration.id) {
          activeDemoIdRef.current = null;
          setPreview(null);
          onDemoEndRef.current?.();
        }
      }, endDelay);
      timersRef.current.push(endTimerId);
    }

    return () => {
      clearPreviewTimers();
    };
    // We intentionally key on demonstration identity/content, not live `fen`,
    // so the preview runs cleanly to completion unless cancelled or replaced.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demonstration?.id, clearPreviewTimers]);

  const isPreviewActive = preview !== null && demonstration !== null;
  const activeFen = isPreviewActive ? preview.displayFen : fen;

  // Derived selection & promotion state automatically clear on FEN change or preview
  const selectedSquare =
    !isPreviewActive && selection && selection.fen === fen ? selection.square : null;
  const activePromotion =
    !isPreviewActive && pendingPromotion && pendingPromotion.fen === fen
      ? pendingPromotion
      : null;

  // Allow Escape to cancel an open promotion picker
  useEffect(() => {
    if (!activePromotion) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPendingPromotion(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePromotion]);

  // Build local chess.js instance for current real FEN (for click-to-move & promotion checks)
  const localChess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return null;
    }
  }, [fen]);

  const legalTargets = useMemo<string[]>(() => {
    if (!selectedSquare || isPreviewActive) return [];
    if (getLegalTargets) {
      return getLegalTargets(selectedSquare);
    }
    if (!localChess) return [];
    try {
      const moves = localChess.moves({ square: selectedSquare as Square, verbose: true });
      return moves.map((m) => m.to);
    } catch {
      return [];
    }
  }, [selectedSquare, isPreviewActive, getLegalTargets, localChess]);

  const legalTargetSet = useMemo(() => new Set(legalTargets), [legalTargets]);

  const isLegalPromotionMove = useCallback(
    (from: string, to: string, pieceType: string | undefined): boolean => {
      if (!isPromotionCandidate(pieceType, to)) return false;
      if (!localChess) return true;
      try {
        const moves = localChess.moves({ square: from as Square, verbose: true });
        return moves.some((m) => m.to === to && Boolean(m.promotion));
      } catch {
        return false;
      }
    },
    [localChess],
  );

  const handlePromotionChoice = useCallback(
    (piece: 'q' | 'r' | 'b' | 'n') => {
      if (!activePromotion) return;
      const { from, to } = activePromotion;
      setPendingPromotion(null);
      setSelection(null);
      onMove(from, to, piece);
    },
    [activePromotion, onMove],
  );

  const handlePieceDrop = useCallback(
    ({ piece, sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean => {
      if (isPreviewActive) {
        exitPreview(true);
        return false;
      }
      if (!targetSquare || sourceSquare === targetSquare) {
        return false;
      }

      if (isLegalPromotionMove(sourceSquare, targetSquare, piece?.pieceType)) {
        const color: 'w' | 'b' = piece?.pieceType?.[0] === 'b' ? 'b' : 'w';
        setSelection(null);
        setPendingPromotion({ from: sourceSquare, to: targetSquare, color, fen });
        return false;
      }

      setSelection(null);
      return onMove(sourceSquare, targetSquare, undefined);
    },
    [isPreviewActive, exitPreview, isLegalPromotionMove, fen, onMove],
  );

  const handleSquareClick = useCallback(
    ({ piece, square }: SquareHandlerArgs) => {
      if (isPreviewActive) {
        exitPreview(true);
        return;
      }
      if (activePromotion) {
        return;
      }

      // Clicking a legal destination completes click-to-move
      if (selectedSquare && legalTargetSet.has(square)) {
        const selectedPiece = localChess?.get(selectedSquare as Square);
        const pieceCode = selectedPiece
          ? `${selectedPiece.color}${selectedPiece.type.toUpperCase()}`
          : undefined;

        if (isLegalPromotionMove(selectedSquare, square, pieceCode)) {
          const color: 'w' | 'b' = selectedPiece?.color === 'b' ? 'b' : 'w';
          setSelection(null);
          setPendingPromotion({ from: selectedSquare, to: square, color, fen });
          return;
        }

        setSelection(null);
        onMove(selectedSquare, square, undefined);
        return;
      }

      // Clicking the already selected square deselects
      if (selectedSquare === square) {
        setSelection(null);
        return;
      }

      // Select piece belonging to side-to-move
      const turn = localChess?.turn();
      if (piece && (!turn || piece.pieceType[0] === turn)) {
        setSelection({ square, fen });
        return;
      }

      setSelection(null);
    },
    [
      isPreviewActive,
      exitPreview,
      activePromotion,
      selectedSquare,
      legalTargetSet,
      localChess,
      isLegalPromotionMove,
      onMove,
      fen,
    ],
  );

  // During preview, suppress stale pre-preview highlights/arrows from the real position
  const visibleAnnotations = isPreviewActive
    ? (previewAnnotations ?? EMPTY_ANNOTATIONS)
    : annotations;

  // Merge last-move tint, active highlights, selected square, and click-to-move dots
  const squareStyles = useMemo<Record<string, CSSProperties>>(() => {
    const styles: Record<string, CSSProperties> = {};

    if (!isPreviewActive && lastMove) {
      styles[lastMove.from] = { backgroundColor: 'rgba(155, 199, 0, 0.32)' };
      styles[lastMove.to] = { backgroundColor: 'rgba(155, 199, 0, 0.42)' };
    }

    for (const highlight of visibleAnnotations.highlights) {
      styles[highlight.square] = {
        ...styles[highlight.square],
        ...HIGHLIGHT_STYLES[highlight.color],
      };
    }

    if (selectedSquare) {
      styles[selectedSquare] = {
        ...styles[selectedSquare],
        backgroundColor: 'rgba(212, 175, 55, 0.5)',
      };

      for (const target of legalTargets) {
        const hasPieceOnTarget = Boolean(localChess?.get(target as Square));
        styles[target] = {
          ...styles[target],
          background: hasPieceOnTarget
            ? 'radial-gradient(circle, transparent 60%, rgba(38, 36, 33, 0.34) 63%, rgba(38, 36, 33, 0.34) 76%, transparent 79%)'
            : 'radial-gradient(circle, rgba(38, 36, 33, 0.28) 21%, transparent 24%)',
        };
      }
    }

    return styles;
  }, [
    isPreviewActive,
    lastMove,
    visibleAnnotations.highlights,
    selectedSquare,
    legalTargets,
    localChess,
  ]);

  const arrows = useMemo<Arrow[]>(
    () =>
      visibleAnnotations.arrows.map((arrow) => ({
        startSquare: arrow.from,
        endSquare: arrow.to,
        color: ARROW_COLORS[arrow.color],
      })),
    [visibleAnnotations.arrows],
  );

  const chessboardOptions = useMemo<ChessboardOptions>(
    () => ({
      id: 'tutor2-chessboard',
      position: activeFen,
      boardOrientation: orientation,
      squareStyles,
      arrows,
      lightSquareStyle: LIGHT_SQUARE_STYLE,
      darkSquareStyle: DARK_SQUARE_STYLE,
      darkSquareNotationStyle: DARK_NOTATION_STYLE,
      lightSquareNotationStyle: LIGHT_NOTATION_STYLE,
      boardStyle: BOARD_STYLE,
      showNotation: true,
      showAnimations: true,
      animationDurationInMs: isPreviewActive ? 340 : 180,
      allowDragging: !isPreviewActive && !activePromotion,
      allowDrawingArrows: !isPreviewActive && !activePromotion,
      clearArrowsOnClick: true,
      clearArrowsOnPositionChange: true,
      onPieceDrop: handlePieceDrop,
      onSquareClick: handleSquareClick,
    }),
    [
      activeFen,
      orientation,
      squareStyles,
      arrows,
      isPreviewActive,
      activePromotion,
      handlePieceDrop,
      handleSquareClick,
    ],
  );

  const openingTitle = formatOpeningTitle(opening, Boolean(lastMove));
  const resetEnabled = canReset ?? (canGoBack || canGoForward);
  const demoMoves = demonstration?.movesDe.length
    ? demonstration.movesDe
    : (demonstration?.moves ?? []);

  const boardColumnWidth = 'w-full max-w-[min(640px,calc(100vh-188px))]';
  const branchMoveNumber = Math.floor(Math.max(0, sideLineBranchPly ?? 0) / 2) + 1;
  const formatPlayer = (name: string, rating?: number) =>
    rating ? `${name} (${rating})` : name;

  return (
    <section
      aria-label="Schachbrett"
      className="flex flex-col items-center justify-center w-full h-full min-h-0 gap-2"
    >
      {/* Opening Header + Compact Session/Lichess Actions */}
      <div className={`${boardColumnWidth} flex items-center justify-between gap-2 px-1`}>
        <div className="flex items-center gap-2 min-w-0">
          <h1
            data-testid="opening-header"
            className="text-base sm:text-lg font-bold tracking-tight text-[#e5e2dc] truncate"
            title={openingTitle}
          >
            {openingTitle}
          </h1>
          {opening?.eco ? (
            <span className="shrink-0 rounded bg-[#302e2b] border border-[#3d3a35] px-1.5 py-0.5 text-xs font-mono text-[#9e9b95]">
              {opening.eco}
            </span>
          ) : null}
          {isCheckmate ? (
            <span className="shrink-0 rounded-full bg-[#d64545]/20 border border-[#d64545]/60 px-2 py-0.5 text-xs font-bold text-[#f3a6a6]">
              Schachmatt
            </span>
          ) : isStalemate ? (
            <span className="shrink-0 rounded-full bg-[#302e2b] border border-[#3d3a35] px-2 py-0.5 text-xs font-bold text-[#9e9b95]">
              Patt
            </span>
          ) : isCheck ? (
            <span className="shrink-0 rounded-full bg-[#d4af37]/20 border border-[#d4af37]/60 px-2 py-0.5 text-xs font-bold text-[#e8cb68]">
              Schach
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {onOpenSaveSession ? (
            <button
              type="button"
              onClick={onOpenSaveSession}
              title="Aktuelle Sitzung speichern"
              className="inline-flex items-center gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-1.5 sm:px-2 py-1 text-xs font-medium text-[#e5e2dc] whitespace-nowrap transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
            >
              <Bookmark className="h-3.5 w-3.5 text-[#769656]" aria-hidden="true" />
              <span>Speichern</span>
            </button>
          ) : null}

          {onOpenLoadSession && savedSessionsCount > 0 ? (
            <button
              type="button"
              onClick={onOpenLoadSession}
              title="Gespeicherte Sitzung laden"
              className="inline-flex items-center gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-1.5 sm:px-2 py-1 text-xs font-medium text-[#e5e2dc] whitespace-nowrap transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#d4af37]" aria-hidden="true" />
              <span>Laden</span>
            </button>
          ) : null}

          {onOpenLichessImport ? (
            <button
              type="button"
              onClick={onOpenLichessImport}
              title="Lichess-Partie per URL laden"
              className="inline-flex items-center gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-1.5 sm:px-2 py-1 text-xs font-medium text-[#e5e2dc] whitespace-nowrap transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5 text-[#9e9b95]" aria-hidden="true" />
              <span>Lichess</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Permanently Reserved Slim Status Strip (Preview / Ausprobier-Modus / Lichess Players – zero layout jump, never covers board) */}
      <div
        data-testid="preview-status-strip"
        className={`${boardColumnWidth} h-9 flex items-center`}
      >
        {isPreviewActive ? (
          <div className="w-full h-full flex items-center justify-between gap-2 rounded-lg border border-[#d4af37]/80 bg-[#302e2b] px-3 text-xs text-[#e5e2dc] shadow-sm overflow-hidden">
            <button
              type="button"
              data-testid="preview-badge"
              onClick={() => exitPreview(true)}
              className="flex items-center gap-2 min-w-0 text-left font-bold text-[#e8cb68] hover:text-[#f5df8c] focus:outline-none cursor-pointer truncate"
            >
              <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Vorschau – klicke oder warte für Rückkehr</span>
            </button>

            {demoMoves.length > 0 ? (
              <div className="flex items-center gap-1 shrink-0 font-mono text-[11px]">
                {demoMoves.map((moveSan, index) => {
                  const isCurrentStep = preview.stepIndex === index;
                  const isPlayedStep = preview.stepIndex > index;
                  return (
                    <span
                      key={`${demonstration.id}-${index}-${moveSan}`}
                      className={`rounded px-1.5 py-0.5 transition-colors ${
                        isCurrentStep
                          ? 'bg-[#d4af37] text-[#262421] font-bold'
                          : isPlayedStep
                            ? 'bg-[#3d3a35] text-[#e5e2dc]'
                            : 'bg-[#262421] text-[#9e9b95]'
                      }`}
                    >
                      {moveSan}
                    </span>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : loadedLichessGame && isExploringSideLine ? (
          <div
            data-testid="sideline-status-bar"
            className="w-full h-full flex items-center justify-between gap-2 rounded-lg border border-[#d4af37]/65 bg-[#d4af37]/12 px-3 text-xs text-[#e8cb68] overflow-hidden"
          >
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="font-bold truncate">
                Ausprobier-Modus (Abweichung ab Zug {branchMoveNumber})
              </span>
            </div>

            {onRestoreOriginalGame ? (
              <button
                type="button"
                onClick={onRestoreOriginalGame}
                className="shrink-0 inline-flex items-center gap-1 rounded bg-[#d4af37] px-2.5 py-1 text-[11px] font-bold text-[#262421] transition-colors hover:bg-[#e5c24f] cursor-pointer"
              >
                <Undo2 className="h-3 w-3" aria-hidden="true" />
                <span>Originalpartie wiederherstellen</span>
              </button>
            ) : null}
          </div>
        ) : loadedLichessGame ? (
          <div
            data-testid="lichess-players-bar"
            className="w-full h-full flex items-center justify-between gap-2 rounded-lg border border-[#3d3a35] bg-[#2b2926] px-3 text-xs text-[#c9c5be] overflow-hidden"
          >
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#f0d9b5]" aria-hidden="true" />
              <span className="font-medium text-[#e5e2dc] truncate">
                {formatPlayer(loadedLichessGame.white.name, loadedLichessGame.white.rating)}
              </span>
              <span className="text-[#9e9b95] shrink-0">vs.</span>
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#3d3a35] border border-[#9e9b95]" aria-hidden="true" />
              <span className="font-medium text-[#e5e2dc] truncate">
                {formatPlayer(loadedLichessGame.black.name, loadedLichessGame.black.rating)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {loadedLichessGame.userColor ? (
                <span className="rounded bg-[#769656]/20 border border-[#769656]/50 px-1.5 py-0.5 text-[11px] font-bold text-[#c6dfa9]">
                  Du: {loadedLichessGame.userColor === 'w' ? 'Weiß' : 'Schwarz'}
                </span>
              ) : null}
              <a
                href={loadedLichessGame.url}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-[#9e9b95] hover:text-[#e5e2dc] underline underline-offset-2"
              >
                Lichess
              </a>
            </div>
          </div>
        ) : null}
      </div>

      {/* Chessboard Container with Preview Mode Ring & Promotion Picker */}
      <div className={`relative ${boardColumnWidth}`}>
        <div
          data-testid="board-frame"
          data-preview-active={isPreviewActive ? 'true' : 'false'}
          onClick={isPreviewActive ? () => exitPreview(true) : undefined}
          className={`relative aspect-square w-full rounded-lg transition-shadow duration-200 ${
            isPreviewActive
              ? 'board-preview-ring border-2 border-[#d4af37] cursor-pointer'
              : 'border border-[#3d3a35]'
          }`}
        >
          <Chessboard options={chessboardOptions} />

          {/* Compact Pawn Promotion Picker (supports Dame, Turm, Läufer, Springer) */}
          {activePromotion ? (
            <div
              data-testid="promotion-backdrop"
              onClick={() => setPendingPromotion(null)}
              className="absolute inset-0 z-30 flex items-center justify-center rounded-lg bg-black/55 backdrop-blur-[1px]"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Bauernumwandlung wählen"
                data-testid="promotion-picker"
                onClick={(event) => event.stopPropagation()}
                className="rounded-xl border border-[#3d3a35] bg-[#2b2926] p-3.5 shadow-2xl"
              >
                <p className="mb-2.5 text-center text-xs font-bold uppercase tracking-wider text-[#9e9b95]">
                  Umwandlung wählen
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {PROMOTION_CHOICES.map((choice) => (
                    <button
                      key={choice.piece}
                      type="button"
                      onClick={() => handlePromotionChoice(choice.piece)}
                      aria-label={choice.label}
                      className="flex flex-col items-center justify-center gap-1 rounded-lg border border-[#3d3a35] bg-[#302e2b] px-3 py-2.5 text-[#e5e2dc] transition-colors hover:border-[#769656] hover:bg-[#3a3733] cursor-pointer"
                    >
                      <span className="text-2xl leading-none" aria-hidden="true">
                        {activePromotion.color === 'w'
                          ? choice.symbolWhite
                          : choice.symbolBlack}
                      </span>
                      <span className="text-xs font-medium">{choice.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Control Bar (fits cleanly inside 390px viewports without clipping/overflow) */}
      <div
        role="toolbar"
        aria-label="Brett-Steuerung"
        className={`${boardColumnWidth} flex items-center justify-between gap-1 sm:gap-2 pt-0.5 min-w-0`}
      >
        <button
          type="button"
          onClick={onReset}
          disabled={!resetEnabled}
          className="inline-flex items-center gap-1 sm:gap-1.5 rounded-md border border-[#3d3a35] bg-[#302e2b] px-2 sm:px-3 py-2 text-xs sm:text-sm font-medium text-[#e5e2dc] whitespace-nowrap shrink-0 transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#9e9b95]" aria-hidden="true" />
          <span>Neustart</span>
        </button>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onBack}
            disabled={!canGoBack}
            aria-label="Einen Zug zurück"
            className="inline-flex items-center gap-0.5 sm:gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-2 sm:px-3.5 py-2 text-xs sm:text-sm font-medium text-[#e5e2dc] whitespace-nowrap shrink-0 transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
            <span>Zurück</span>
          </button>

          <button
            type="button"
            onClick={onForward}
            disabled={!canGoForward}
            aria-label="Einen Zug vor"
            className="inline-flex items-center gap-0.5 sm:gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-2 sm:px-3.5 py-2 text-xs sm:text-sm font-medium text-[#e5e2dc] whitespace-nowrap shrink-0 transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span>Vor</span>
            <ChevronRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={onFlipOrientation}
          aria-label="Brett drehen"
          className="inline-flex items-center gap-1 sm:gap-1.5 rounded-md border border-[#3d3a35] bg-[#302e2b] px-2 sm:px-3 py-2 text-xs sm:text-sm font-medium text-[#e5e2dc] whitespace-nowrap shrink-0 transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#9e9b95]" aria-hidden="true" />
          <span>Drehen</span>
        </button>
      </div>
    </section>
  );
}

export default ChessBoardView;
