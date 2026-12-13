import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Chess } from 'chess.js';
import type { Square } from 'chess.js';
import { Chessboard } from 'react-chessboard';
import type { Arrow, ChessboardOptions, PieceDropHandlerArgs, SquareHandlerArgs } from 'react-chessboard';
import { ChevronLeft, ChevronRight, Eye, RefreshCw, RotateCcw } from 'lucide-react';
import type {
  BoardAnnotations,
  BoardOrientation,
  DemonstrateLineRequest,
  HighlightColor,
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
  /** Tutor board annotations: square highlights & arrows */
  annotations: BoardAnnotations;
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

const DEFAULT_DEMO_STEP_DELAY_MS = 900;
const DEMO_START_DELAY_MS = 280;
const DEMO_END_HOLD_MS = 1500;

interface PreviewState {
  demoId: string;
  stepIndex: number; // -1 = startFen, 0..fens.length-1 = move steps
  displayFen: string;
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

function isPromotionMove(pieceType: string | undefined, targetSquare: string): boolean {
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
}: ChessBoardViewProps) {
  const [selection, setSelection] = useState<{ square: string; fen: string } | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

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

  // Derived selection automatically clears when board FEN changes or preview starts
  const selectedSquare =
    !isPreviewActive && selection && selection.fen === fen ? selection.square : null;

  // Build local chess.js instance for current real FEN (for click-to-move legal targets)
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

  const handlePieceDrop = useCallback(
    ({ piece, sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean => {
      if (isPreviewActive) {
        exitPreview(true);
        return false;
      }
      if (!targetSquare || sourceSquare === targetSquare) {
        return false;
      }
      const promotion = isPromotionMove(piece?.pieceType, targetSquare) ? 'q' : undefined;
      setSelection(null);
      return onMove(sourceSquare, targetSquare, promotion);
    },
    [isPreviewActive, exitPreview, onMove],
  );

  const handleSquareClick = useCallback(
    ({ piece, square }: SquareHandlerArgs) => {
      if (isPreviewActive) {
        exitPreview(true);
        return;
      }

      // Clicking a legal destination completes click-to-move
      if (selectedSquare && legalTargetSet.has(square)) {
        const selectedPiece = localChess?.get(selectedSquare as Square);
        const pieceCode = selectedPiece
          ? `${selectedPiece.color}${selectedPiece.type.toUpperCase()}`
          : undefined;
        const promotion = isPromotionMove(pieceCode, square) ? 'q' : undefined;
        setSelection(null);
        onMove(selectedSquare, square, promotion);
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
    [isPreviewActive, exitPreview, selectedSquare, legalTargetSet, localChess, onMove, fen],
  );

  // Merge last-move tint, tutor highlights, selected square, and click-to-move dots
  const squareStyles = useMemo<Record<string, CSSProperties>>(() => {
    const styles: Record<string, CSSProperties> = {};

    if (!isPreviewActive && lastMove) {
      styles[lastMove.from] = { backgroundColor: 'rgba(155, 199, 0, 0.32)' };
      styles[lastMove.to] = { backgroundColor: 'rgba(155, 199, 0, 0.42)' };
    }

    for (const highlight of annotations.highlights) {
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
  }, [isPreviewActive, lastMove, annotations.highlights, selectedSquare, legalTargets, localChess]);

  const arrows = useMemo<Arrow[]>(
    () =>
      annotations.arrows.map((arrow) => ({
        startSquare: arrow.from,
        endSquare: arrow.to,
        color: ARROW_COLORS[arrow.color],
      })),
    [annotations.arrows],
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
      allowDragging: !isPreviewActive,
      allowDrawingArrows: !isPreviewActive,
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
      handlePieceDrop,
      handleSquareClick,
    ],
  );

  const openingTitle = formatOpeningTitle(opening, Boolean(lastMove));
  const resetEnabled = canReset ?? (canGoBack || canGoForward);
  const demoMoves = demonstration?.movesDe.length
    ? demonstration.movesDe
    : (demonstration?.moves ?? []);

  return (
    <section
      aria-label="Schachbrett"
      className="flex flex-col items-center justify-center w-full h-full min-h-0 gap-3"
    >
      {/* Opening Header */}
      <div className="w-full max-w-[min(640px,calc(100vh-148px))] flex items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2.5 min-w-0">
          <h1
            data-testid="opening-header"
            className="text-lg sm:text-xl font-bold tracking-tight text-[#e5e2dc] truncate"
            title={openingTitle}
          >
            {openingTitle}
          </h1>
          {opening?.eco ? (
            <span className="shrink-0 rounded bg-[#302e2b] border border-[#3d3a35] px-1.5 py-0.5 text-xs font-mono text-[#9e9b95]">
              {opening.eco}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isCheckmate ? (
            <span className="rounded-full bg-[#d64545]/20 border border-[#d64545]/60 px-2.5 py-0.5 text-xs font-bold text-[#f3a6a6]">
              Schachmatt
            </span>
          ) : isStalemate ? (
            <span className="rounded-full bg-[#302e2b] border border-[#3d3a35] px-2.5 py-0.5 text-xs font-bold text-[#9e9b95]">
              Patt
            </span>
          ) : isCheck ? (
            <span className="rounded-full bg-[#d4af37]/20 border border-[#d4af37]/60 px-2.5 py-0.5 text-xs font-bold text-[#e8cb68]">
              Schach
            </span>
          ) : null}
        </div>
      </div>

      {/* Chessboard Container with Preview Mode Ring & Badge */}
      <div className="relative w-full max-w-[min(640px,calc(100vh-148px))]">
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

          {/* Animated Demonstration Preview Badge */}
          {isPreviewActive ? (
            <div className="pointer-events-auto absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#d4af37]/80 bg-[#262421]/92 px-3 py-2 text-xs text-[#e5e2dc] shadow-lg backdrop-blur-xs">
              <button
                type="button"
                data-testid="preview-badge"
                onClick={(event) => {
                  event.stopPropagation();
                  exitPreview(true);
                }}
                className="flex items-center gap-2 text-left font-bold text-[#e8cb68] hover:text-[#f5df8c] focus:outline-none cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Vorschau – klicke oder warte für Rückkehr</span>
              </button>

              {demoMoves.length > 0 ? (
                <div className="flex items-center gap-1 font-mono text-[11px]">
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
                              : 'bg-[#302e2b] text-[#9e9b95]'
                        }`}
                      >
                        {moveSan}
                      </span>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Control Bar */}
      <div
        role="toolbar"
        aria-label="Brett-Steuerung"
        className="w-full max-w-[min(640px,calc(100vh-148px))] flex items-center justify-between gap-2 pt-0.5"
      >
        <button
          type="button"
          onClick={onReset}
          disabled={!resetEnabled}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#3d3a35] bg-[#302e2b] px-3 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          <RotateCcw className="h-4 w-4 text-[#9e9b95]" aria-hidden="true" />
          <span>Neustart</span>
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            disabled={!canGoBack}
            aria-label="Einen Zug zurück"
            className="inline-flex items-center gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-3.5 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>Zurück</span>
          </button>

          <button
            type="button"
            onClick={onForward}
            disabled={!canGoForward}
            aria-label="Einen Zug vor"
            className="inline-flex items-center gap-1 rounded-md border border-[#3d3a35] bg-[#302e2b] px-3.5 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span>Vor</span>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={onFlipOrientation}
          aria-label="Brett drehen"
          className="inline-flex items-center gap-1.5 rounded-md border border-[#3d3a35] bg-[#302e2b] px-3 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
        >
          <RefreshCw className="h-4 w-4 text-[#9e9b95]" aria-hidden="true" />
          <span>Drehen</span>
        </button>
      </div>
    </section>
  );
}

export default ChessBoardView;
