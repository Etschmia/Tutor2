import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChessboardOptions } from 'react-chessboard';
import { ChessBoardView } from '../ChessBoardView';
import type { BoardAnnotations, DemonstrateLineRequest, OpeningInfo } from '../../types';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const AFTER_E5_FEN = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1';
const PROMOTION_FEN = '8/4P2k/8/8/8/8/8/4K3 w - - 0 1';

let latestBoardOptions: ChessboardOptions | undefined;

vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options?: ChessboardOptions }) => {
    latestBoardOptions = options;
    return (
      <div
        data-testid="mock-chessboard"
        data-fen={typeof options?.position === 'string' ? options.position : ''}
        data-orientation={options?.boardOrientation ?? 'white'}
        data-arrows={JSON.stringify(options?.arrows ?? [])}
        data-highlights={JSON.stringify(Object.keys(options?.squareStyles ?? {}))}
        data-allow-dragging={String(options?.allowDragging ?? true)}
      />
    );
  },
}));

const emptyAnnotations: BoardAnnotations = {
  highlights: [],
  arrows: [],
};

describe('ChessBoardView', () => {
  afterEach(() => {
    latestBoardOptions = undefined;
    vi.useRealTimers();
  });

  it('displays the German opening name with ECO code and Lichess square styling', () => {
    const opening: OpeningInfo = {
      eco: 'C50',
      nameDe: 'Italienische Partie: Giuoco Piano',
      nameEn: 'Italian Game: Giuoco Piano',
    };

    render(
      <ChessBoardView
        fen={AFTER_E4_FEN}
        orientation="white"
        opening={opening}
        annotations={{
          highlights: [
            { square: 'e4', color: 'green' },
            { square: 'f7', color: 'red' },
            { square: 'c4', color: 'yellow' },
          ],
          arrows: [{ from: 'f1', to: 'c4', color: 'green' }],
        }}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={true}
        canGoForward={false}
      />,
    );

    expect(screen.getByTestId('opening-header')).toHaveTextContent(
      'Italienische Partie · Giuoco Piano',
    );
    expect(screen.getByText('C50')).toBeInTheDocument();

    expect(latestBoardOptions?.lightSquareStyle).toEqual({ backgroundColor: '#f0d9b5' });
    expect(latestBoardOptions?.darkSquareStyle).toEqual({ backgroundColor: '#b58863' });
    expect(latestBoardOptions?.squareStyles?.e4).toBeDefined();
    expect(latestBoardOptions?.squareStyles?.f7).toBeDefined();
    expect(latestBoardOptions?.squareStyles?.c4).toBeDefined();
    expect(latestBoardOptions?.arrows).toEqual([
      {
        startSquare: 'f1',
        endSquare: 'c4',
        color: 'rgba(118, 150, 86, 0.88)',
      },
    ]);
  });

  it('shows Grundstellung when opening is null and no moves played, plus check badges', () => {
    render(
      <ChessBoardView
        fen={START_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={false}
        canGoForward={false}
        isCheck={true}
      />,
    );

    expect(screen.getByTestId('opening-header')).toHaveTextContent('Grundstellung');
    expect(screen.getByText('Schach')).toBeInTheDocument();
    // Reserved status strip is always mounted outside board-frame (zero layout jump)
    const strip = screen.getByTestId('preview-status-strip');
    const frame = screen.getByTestId('board-frame');
    expect(frame.contains(strip)).toBe(false);
  });

  it('wires drag-and-drop and click-to-move to onMove', () => {
    const onMove = vi.fn(() => true);

    render(
      <ChessBoardView
        fen={START_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={onMove}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={false}
        canGoForward={false}
      />,
    );

    // Drag-and-drop e2 -> e4
    const dropped = latestBoardOptions?.onPieceDrop?.({
      piece: { isSparePiece: false, position: 'e2', pieceType: 'wP' },
      sourceSquare: 'e2',
      targetSquare: 'e4',
    });
    expect(dropped).toBe(true);
    expect(onMove).toHaveBeenCalledWith('e2', 'e4', undefined);

    // Click-to-move: select white pawn on d2, then click legal target d4
    act(() => {
      latestBoardOptions?.onSquareClick?.({
        piece: { pieceType: 'wP' },
        square: 'd2',
      });
    });

    // Legal target squares d3 and d4 should be styled
    expect(latestBoardOptions?.squareStyles?.d4).toBeDefined();

    act(() => {
      latestBoardOptions?.onSquareClick?.({
        piece: null,
        square: 'd4',
      });
    });
    expect(onMove).toHaveBeenCalledWith('d2', 'd4', undefined);
  });

  it('opens a promotion picker supporting underpromotion (Dame/Turm/Läufer/Springer) and Escape cancel', () => {
    const onMove = vi.fn(() => true);

    render(
      <ChessBoardView
        fen={PROMOTION_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={onMove}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={false}
        canGoForward={false}
      />,
    );

    // Drag-and-drop pawn to 8th rank opens promotion picker without calling onMove yet
    act(() => {
      latestBoardOptions?.onPieceDrop?.({
        piece: { isSparePiece: false, position: 'e7', pieceType: 'wP' },
        sourceSquare: 'e7',
        targetSquare: 'e8',
      });
    });

    expect(onMove).not.toHaveBeenCalled();
    const picker = screen.getByTestId('promotion-picker');
    expect(within(picker).getByRole('button', { name: 'Dame' })).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Turm' })).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Läufer' })).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Springer' })).toBeInTheDocument();

    // Cancel via Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('promotion-picker')).not.toBeInTheDocument();
    expect(onMove).not.toHaveBeenCalled();

    // Click-to-move promotion -> choose Springer (underpromotion 'n')
    act(() => {
      latestBoardOptions?.onSquareClick?.({
        piece: { pieceType: 'wP' },
        square: 'e7',
      });
    });
    act(() => {
      latestBoardOptions?.onSquareClick?.({
        piece: null,
        square: 'e8',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Springer' }));
    expect(onMove).toHaveBeenCalledWith('e7', 'e8', 'n');
    expect(screen.queryByTestId('promotion-picker')).not.toBeInTheDocument();
  });

  it('wires bottom control bar buttons and respects disabled flags', () => {
    const onReset = vi.fn();
    const onBack = vi.fn();
    const onForward = vi.fn();
    const onFlipOrientation = vi.fn();

    render(
      <ChessBoardView
        fen={AFTER_E4_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={vi.fn(() => true)}
        onReset={onReset}
        onBack={onBack}
        onForward={onForward}
        onFlipOrientation={onFlipOrientation}
        canGoBack={true}
        canGoForward={false}
      />,
    );

    const resetBtn = screen.getByRole('button', { name: /Neustart/i });
    const backBtn = screen.getByRole('button', { name: /zurück/i });
    const forwardBtn = screen.getByRole('button', { name: /vor/i });
    const flipBtn = screen.getByRole('button', { name: /drehen/i });

    expect(resetBtn).toBeEnabled();
    expect(backBtn).toBeEnabled();
    expect(forwardBtn).toBeDisabled();
    expect(flipBtn).toBeEnabled();

    fireEvent.click(resetBtn);
    fireEvent.click(backBtn);
    fireEvent.click(flipBtn);

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onFlipOrientation).toHaveBeenCalledTimes(1);
  });

  it('renders preview badge in reserved strip outside board, suppresses stale real-position annotations, and auto-returns cleanly', () => {
    vi.useFakeTimers();
    const onDemoEnd = vi.fn();

    const demo: DemonstrateLineRequest = {
      id: 'demo-1',
      moves: ['e4', 'e5'],
      movesDe: ['e4', 'e5'],
      startFen: START_FEN,
      fens: [AFTER_E4_FEN, AFTER_E5_FEN],
      returnToCurrent: true,
      stepDelayMs: 600,
    };

    render(
      <ChessBoardView
        fen={START_FEN}
        orientation="white"
        opening={null}
        annotations={{
          highlights: [{ square: 'e4', color: 'green' }],
          arrows: [{ from: 'e2', to: 'e4', color: 'green' }],
        }}
        demonstration={demo}
        onDemonstrationEnd={onDemoEnd}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={false}
        canGoForward={false}
      />,
    );

    const board = screen.getByTestId('mock-chessboard');
    const frame = screen.getByTestId('board-frame');
    const strip = screen.getByTestId('preview-status-strip');
    const badge = screen.getByTestId('preview-badge');

    expect(frame).toHaveAttribute('data-preview-active', 'true');
    expect(board).toHaveAttribute('data-allow-dragging', 'false');
    // Badge lives in the reserved strip above the board, NOT overlapping board pieces
    expect(strip.contains(badge)).toBe(true);
    expect(frame.contains(badge)).toBe(false);
    expect(badge).toHaveTextContent('Vorschau – klicke oder warte für Rückkehr');

    // Stale pre-preview highlights & arrows from the real position are suppressed during preview
    expect(latestBoardOptions?.arrows).toEqual([]);
    expect(latestBoardOptions?.squareStyles).toEqual({});

    // Advance past start delay -> step 0 (e4)
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(board).toHaveAttribute('data-fen', AFTER_E4_FEN);

    // Advance by stepDelayMs -> step 1 (e5)
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(board).toHaveAttribute('data-fen', AFTER_E5_FEN);

    // Advance past end hold -> auto-returns to START_FEN and restores real annotations
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(frame).toHaveAttribute('data-preview-active', 'false');
    expect(board).toHaveAttribute('data-fen', START_FEN);
    expect(latestBoardOptions?.arrows).toHaveLength(1);
    expect(latestBoardOptions?.squareStyles?.e4).toBeDefined();
    expect(onDemoEnd).toHaveBeenCalledTimes(1);
  });

  it('returns immediately to the real position when clicking the preview badge', () => {
    vi.useFakeTimers();
    const onDemoEnd = vi.fn();

    const demo: DemonstrateLineRequest = {
      id: 'demo-2',
      moves: ['e4'],
      movesDe: ['e4'],
      startFen: START_FEN,
      fens: [AFTER_E4_FEN],
      returnToCurrent: true,
      stepDelayMs: 1000,
    };

    render(
      <ChessBoardView
        fen={START_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        demonstration={demo}
        onDemonstrationEnd={onDemoEnd}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={false}
        canGoForward={false}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-fen', AFTER_E4_FEN);

    fireEvent.click(screen.getByTestId('preview-badge'));

    expect(screen.getByTestId('board-frame')).toHaveAttribute('data-preview-active', 'false');
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-fen', START_FEN);
    expect(onDemoEnd).toHaveBeenCalledTimes(1);

    // Ensure cancelled timers do not re-trigger preview or onDemoEnd
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onDemoEnd).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mock-chessboard')).toHaveAttribute('data-fen', START_FEN);
  });

  it('hides Laden button when 0 saved sessions, shows players bar and Ausprobier-Modus restore button for Lichess games', () => {
    const onOpenSave = vi.fn();
    const onOpenLoad = vi.fn();
    const onOpenLichess = vi.fn();
    const onRestore = vi.fn();

    const lichessGame = {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1520 },
      black: { name: 'Alexdem51', rating: 1540 },
      movesEn: ['e4', 'e5'],
      analysis: {},
      userColor: 'w' as const,
      initialOrientation: 'white' as const,
    };

    const { rerender } = render(
      <ChessBoardView
        fen={AFTER_E4_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={true}
        canGoForward={false}
        savedSessionsCount={0}
        onOpenSaveSession={onOpenSave}
        onOpenLoadSession={onOpenLoad}
        onOpenLichessImport={onOpenLichess}
        loadedLichessGame={lichessGame}
        isExploringSideLine={false}
        onRestoreOriginalGame={onRestore}
      />,
    );

    // Laden button must be hidden when 0 sessions are saved
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Laden' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lichess' })).toBeInTheDocument();

    // Players bar shown in reserved strip outside board
    const playersBar = screen.getByTestId('lichess-players-bar');
    expect(playersBar).toHaveTextContent('RitterRunkel (1520)');
    expect(playersBar).toHaveTextContent('Alexdem51 (1540)');
    expect(playersBar).toHaveTextContent('Du: Weiß');

    // Now with savedSessionsCount > 0 and active Ausprobier-Modus
    rerender(
      <ChessBoardView
        fen={AFTER_E4_FEN}
        orientation="white"
        opening={null}
        annotations={emptyAnnotations}
        onMove={vi.fn(() => true)}
        onReset={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onFlipOrientation={vi.fn()}
        canGoBack={true}
        canGoForward={false}
        savedSessionsCount={2}
        onOpenSaveSession={onOpenSave}
        onOpenLoadSession={onOpenLoad}
        onOpenLichessImport={onOpenLichess}
        loadedLichessGame={lichessGame}
        isExploringSideLine={true}
        sideLineBranchPly={6}
        onRestoreOriginalGame={onRestore}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Laden' }));
    expect(onOpenLoad).toHaveBeenCalledTimes(1);

    const sideLineBar = screen.getByTestId('sideline-status-bar');
    expect(sideLineBar).toHaveTextContent('Ausprobier-Modus (Abweichung ab Zug 4)');
    fireEvent.click(screen.getByRole('button', { name: /Originalpartie wiederherstellen/i }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });
});
