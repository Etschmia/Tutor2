import { useEffect, useMemo, useRef } from 'react';
import type { MoveRecord } from '../types';

export interface MoveListProps {
  /** Full list of played moves in the current game history */
  moves: MoveRecord[];
  /** Active half-move index (0 = starting position, 1..moves.length) */
  currentPly: number;
  /** Called when the user clicks a half-move to jump to that position */
  onSelectPly: (ply: number) => void;
}

interface MoveRow {
  moveNumber: number;
  white?: MoveRecord;
  black?: MoveRecord;
}

export function MoveList({ moves, currentPly, onSelectPly }: MoveListProps) {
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
                  <button
                    ref={row.white.ply === currentPly ? activeButtonRef : null}
                    type="button"
                    onClick={() => onSelectPly(row.white!.ply)}
                    aria-current={row.white.ply === currentPly ? 'step' : undefined}
                    aria-label={`Zug ${row.moveNumber} Weiß: ${row.white.sanDe}`}
                    className={`w-full rounded px-2 py-1 text-left font-medium tabular-nums transition-colors cursor-pointer ${
                      row.white.ply === currentPly
                        ? 'bg-[#769656] text-[#ffffff] font-bold shadow-xs'
                        : 'text-[#e5e2dc] hover:bg-[#3a3733]'
                    }`}
                  >
                    {row.white.sanDe}
                  </button>
                ) : (
                  <span className="px-2 py-1 text-[#9e9b95]/50">…</span>
                )}

                {row.black ? (
                  <button
                    ref={row.black.ply === currentPly ? activeButtonRef : null}
                    type="button"
                    onClick={() => onSelectPly(row.black!.ply)}
                    aria-current={row.black.ply === currentPly ? 'step' : undefined}
                    aria-label={`Zug ${row.moveNumber} Schwarz: ${row.black.sanDe}`}
                    className={`w-full rounded px-2 py-1 text-left font-medium tabular-nums transition-colors cursor-pointer ${
                      row.black.ply === currentPly
                        ? 'bg-[#769656] text-[#ffffff] font-bold shadow-xs'
                        : 'text-[#e5e2dc] hover:bg-[#3a3733]'
                    }`}
                  >
                    {row.black.sanDe}
                  </button>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

export default MoveList;
