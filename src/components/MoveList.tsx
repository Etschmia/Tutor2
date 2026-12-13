import { useEffect, useMemo, useRef } from 'react';
import type { LichessJudgmentGlyph, LichessJudgmentName, MoveRecord } from '../types';

export interface MoveAnnotationBadge {
  glyph: LichessJudgmentGlyph;
  name: LichessJudgmentName;
}

export interface MoveListProps {
  /** Full list of played moves in the current game history */
  moves: MoveRecord[];
  /** Active half-move index (0 = starting position, 1..moves.length) */
  currentPly: number;
  /** Called when the user clicks a half-move to jump to that position */
  onSelectPly: (ply: number) => void;
  /** Optional per-ply Lichess judgment annotations (?! / ? / ??) */
  moveAnnotations?: Record<number, MoveAnnotationBadge>;
}

interface MoveRow {
  moveNumber: number;
  white?: MoveRecord;
  black?: MoveRecord;
}

const JUDGMENT_TITLES_DE: Record<LichessJudgmentName, string> = {
  Inaccuracy: 'Ungenauigkeit',
  Mistake: 'Fehler',
  Blunder: 'Patzer',
};

const JUDGMENT_CLASSES: Record<LichessJudgmentName, { default: string; active: string }> = {
  Inaccuracy: {
    default: 'text-[#e8cb68]',
    active: 'bg-[#262421]/30 text-[#fae38c]',
  },
  Mistake: {
    default: 'text-[#f09a43]',
    active: 'bg-[#262421]/30 text-[#ffc482]',
  },
  Blunder: {
    default: 'text-[#f06e6e]',
    active: 'bg-[#262421]/35 text-[#ffb4b4]',
  },
};

export function MoveList({
  moves,
  currentPly,
  onSelectPly,
  moveAnnotations,
}: MoveListProps) {
  const activeButtonRef = useRef<HTMLButtonElement | null>(null);

  const rows = useMemo<MoveRow[]>(() => {
    const grouped: MoveRow[] = [];
    const byNumber = new Map<number, MoveRow>();

    for (const move of moves) {
      let row = byNumber.get(move.moveNumber);
      if (!row) {
        row = { moveNumber: move.moveNumber };
        byNumber.set(move.moveNumber, row);
        grouped.push(row);
      }
      if (move.color === 'w') {
        row.white = move;
      } else {
        row.black = move;
      }
    }
    return grouped;
  }, [moves]);

  useEffect(() => {
    const node = activeButtonRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [currentPly, moves.length]);

  const renderMoveButton = (move: MoveRecord, colorLabel: 'Weiß' | 'Schwarz') => {
    const isActive = move.ply === currentPly;
    const annotation = moveAnnotations?.[move.ply];
    const titleDe = annotation ? JUDGMENT_TITLES_DE[annotation.name] : undefined;
    const badgeClass = annotation
      ? isActive
        ? JUDGMENT_CLASSES[annotation.name].active
        : JUDGMENT_CLASSES[annotation.name].default
      : '';

    return (
      <button
        ref={isActive ? activeButtonRef : null}
        type="button"
        onClick={() => onSelectPly(move.ply)}
        aria-current={isActive ? 'step' : undefined}
        aria-label={`Zug ${move.moveNumber} ${colorLabel}: ${move.sanDe}${titleDe ? ` (${titleDe})` : ''}`}
        title={titleDe}
        className={`w-full inline-flex items-center justify-between gap-1 rounded px-2 py-1 text-left font-medium tabular-nums transition-colors cursor-pointer ${
          isActive
            ? 'bg-[#769656] text-[#ffffff] font-bold shadow-xs'
            : 'text-[#e5e2dc] hover:bg-[#3a3733]'
        }`}
      >
        <span className="truncate">{move.sanDe}</span>
        {annotation ? (
          <span
            data-testid={`move-glyph-${move.ply}`}
            title={titleDe}
            className={`shrink-0 rounded px-1 text-[11px] font-bold leading-tight ${badgeClass}`}
          >
            {annotation.glyph}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <section
      aria-label="Züge (Deutsch)"
      className="flex flex-col flex-1 min-h-0 overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#3d3a35]/80">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[#9e9b95]">
          Züge (Deutsch)
        </h2>
        {moves.length > 0 ? (
          <span className="text-xs font-mono tabular-nums text-[#9e9b95]">
            {currentPly}/{moves.length}
          </span>
        ) : null}
      </div>

      <div
        data-testid="move-list-scroll"
        className="flex-1 overflow-y-auto px-2 py-2"
      >
        {rows.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-[#9e9b95]">
            Noch keine Züge – ziehe eine Figur auf dem Brett.
          </p>
        ) : (
          <ol className="space-y-0.5 text-sm">
            {rows.map((row) => (
              <li
                key={row.moveNumber}
                className="grid grid-cols-[2.25rem_1fr_1fr] items-center gap-1 rounded px-1 py-0.5 hover:bg-[#302e2b]/60"
              >
                <span className="select-none text-right pr-1.5 font-mono text-xs tabular-nums text-[#9e9b95]">
                  {row.moveNumber}.
                </span>

                {row.white ? (
                  renderMoveButton(row.white, 'Weiß')
                ) : (
                  <span className="px-2 py-1 text-[#9e9b95]/50">…</span>
                )}

                {row.black ? renderMoveButton(row.black, 'Schwarz') : <span />}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

export default MoveList;
