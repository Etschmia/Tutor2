import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MoveList } from '../MoveList';
import type { MoveRecord } from '../../types';

const SAMPLE_MOVES: MoveRecord[] = [
  {
    ply: 1,
    moveNumber: 1,
    color: 'w',
    sanEn: 'e4',
    sanDe: 'e4',
    uci: 'e2e4',
    from: 'e2',
    to: 'e4',
    fen: 'fen-1',
  },
  {
    ply: 2,
    moveNumber: 1,
    color: 'b',
    sanEn: 'e5',
    sanDe: 'e5',
    uci: 'e7e5',
    from: 'e7',
    to: 'e5',
    fen: 'fen-2',
  },
  {
    ply: 3,
    moveNumber: 2,
    color: 'w',
    sanEn: 'Nf3',
    sanDe: 'Sf3',
    uci: 'g1f3',
    from: 'g1',
    to: 'f3',
    fen: 'fen-3',
  },
  {
    ply: 4,
    moveNumber: 2,
    color: 'b',
    sanEn: 'Nc6',
    sanDe: 'Sc6',
    uci: 'b8c6',
    from: 'b8',
    to: 'c6',
    fen: 'fen-4',
  },
  {
    ply: 5,
    moveNumber: 3,
    color: 'w',
    sanEn: 'Bc4',
    sanDe: 'Lc4',
    uci: 'f1c4',
    from: 'f1',
    to: 'c4',
    fen: 'fen-5',
  },
];

describe('MoveList', () => {
  it('renders empty state when no moves have been played', () => {
    render(<MoveList moves={[]} currentPly={0} onSelectPly={vi.fn()} />);

    expect(screen.getByText('Züge (Deutsch)')).toBeInTheDocument();
    expect(screen.getByText(/Noch keine Züge/i)).toBeInTheDocument();
  });

  it('renders German SAN moves grouped by move number and highlights active ply', () => {
    render(<MoveList moves={SAMPLE_MOVES} currentPly={3} onSelectPly={vi.fn()} />);

    expect(screen.getByText('1.')).toBeInTheDocument();
    expect(screen.getByText('2.')).toBeInTheDocument();
    expect(screen.getByText('3.')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Zug 2 Weiß: Sf3' })).toHaveAttribute(
      'aria-current',
      'step',
    );
    expect(screen.getByRole('button', { name: 'Zug 2 Schwarz: Sc6' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByRole('button', { name: 'Zug 3 Weiß: Lc4' })).toBeInTheDocument();
    expect(screen.getByText('3/5')).toBeInTheDocument();
  });

  it('invokes onSelectPly with the clicked half-move ply and auto-scrolls', () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const onSelectPly = vi.fn();
    const { rerender } = render(
      <MoveList moves={SAMPLE_MOVES} currentPly={5} onSelectPly={onSelectPly} />,
    );

    expect(scrollIntoViewMock).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Zug 1 Schwarz: e5' }));
    expect(onSelectPly).toHaveBeenCalledWith(2);

    scrollIntoViewMock.mockClear();
    rerender(<MoveList moves={SAMPLE_MOVES} currentPly={2} onSelectPly={onSelectPly} />);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
  });

  it('renders Lichess judgment glyphs (?!, ?, ??) with German tooltips', () => {
    render(
      <MoveList
        moves={SAMPLE_MOVES}
        currentPly={4}
        onSelectPly={vi.fn()}
        moveAnnotations={{
          2: { glyph: '?!', name: 'Inaccuracy' },
          3: { glyph: '?', name: 'Mistake' },
          4: { glyph: '??', name: 'Blunder' },
        }}
      />,
    );

    expect(screen.getByTestId('move-glyph-2')).toHaveTextContent('?!');
    expect(screen.getByTestId('move-glyph-2')).toHaveAttribute('title', 'Ungenauigkeit');
    expect(screen.getByTestId('move-glyph-3')).toHaveTextContent('?');
    expect(screen.getByTestId('move-glyph-3')).toHaveAttribute('title', 'Fehler');
    expect(screen.getByTestId('move-glyph-4')).toHaveTextContent('??');
    expect(screen.getByTestId('move-glyph-4')).toHaveAttribute('title', 'Patzer');
  });
});
