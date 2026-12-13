import { describe, expect, it } from 'vitest';
import { ChessService, STANDARD_START_FEN, isValidSquare } from '../chessService';

describe('ChessService', () => {
  it('plays moves in English SAN, German SAN, UCI, and object form and tracks history', () => {
    const svc = new ChessService();
    expect(svc.getFen()).toBe(STANDARD_START_FEN);
    expect(svc.getPly()).toBe(0);

    const m1 = svc.playMove('e4');
    const m2 = svc.playMove('e7e5');
    const m3 = svc.playMove('Sf3');
    const m4 = svc.playMove({ from: 'b8', to: 'c6' });
    const m5 = svc.playMove('Lc4');

    expect(m1?.sanEn).toBe('e4');
    expect(m2?.sanEn).toBe('e5');
    expect(m3?.sanEn).toBe('Nf3');
    expect(m3?.sanDe).toBe('Sf3');
    expect(m4?.sanEn).toBe('Nc6');
    expect(m5?.sanEn).toBe('Bc4');
    expect(m5?.sanDe).toBe('Lc4');

    expect(svc.getPly()).toBe(5);
    expect(svc.getHistory()).toHaveLength(5);
    expect(svc.getLastMove()?.sanDe).toBe('Lc4');
    expect(svc.getTurn()).toBe('b');
  });

  it('supports undo, redo, jumpToPly, branching, and reset', () => {
    const svc = new ChessService();
    svc.playMove('e4');
    svc.playMove('e5');
    svc.playMove('Nf3');
    svc.playMove('Nc6');
    const fenAfter4 = svc.getFen();

    expect(svc.canUndo()).toBe(true);
    expect(svc.canRedo()).toBe(false);

    expect(svc.undo()).toBe(true);
    expect(svc.getPly()).toBe(3);
    expect(svc.canRedo()).toBe(true);

    expect(svc.jumpToPly(1)).toBe(true);
    expect(svc.getPly()).toBe(1);
    expect(svc.getActiveHistory()).toHaveLength(1);
    expect(svc.getHistory()).toHaveLength(4);

    expect(svc.jumpToPly(4)).toBe(true);
    expect(svc.getFen()).toBe(fenAfter4);

    expect(svc.jumpToPly(-1)).toBe(false);
    expect(svc.jumpToPly(99)).toBe(false);

    svc.jumpToPly(1);
    const branch = svc.playMove('c5');
    expect(branch?.sanEn).toBe('c5');
    expect(svc.getHistory().map((m) => m.sanEn)).toEqual(['e4', 'c5']);
    expect(svc.canRedo()).toBe(false);

    svc.reset();
    expect(svc.getPly()).toBe(0);
    expect(svc.getHistory()).toHaveLength(0);
    expect(svc.getFen()).toBe(STANDARD_START_FEN);
  });

  it('loads a full move list and positions at requested targetPly via loadMoves', () => {
    const svc = new ChessService();
    const res = svc.loadMoves(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'], 1);
    expect(res).toEqual({ loadedCount: 6, currentPly: 1 });
    expect(svc.getPly()).toBe(1);
    expect(svc.getHistory()).toHaveLength(6);
    expect(svc.getLastMove()?.sanDe).toBe('e4');
    expect(svc.canRedo()).toBe(true);

    // Jumping to ply 6 reaches the end cleanly
    expect(svc.jumpToPly(6)).toBe(true);
    expect(svc.getLastMove()?.sanDe).toBe('Lc5');
  });

  describe('strict local guardrail for all 5 tutor tools', () => {
    it('replaces previous highlights by default (M3), supports replace:false merge, and rejects invalid squares/colors', () => {
      const svc = new ChessService();

      const first = svc.executeTool('highlight_squares', {
        squares: ['e4', 'D5'],
        color: 'green',
      });
      expect(first.ok).toBe(true);
      expect(first.appliedAnnotations?.highlights).toEqual([
        { square: 'e4', color: 'green' },
        { square: 'd5', color: 'green' },
      ]);

      // Default replaces old highlights (matching draw_arrows)
      const replaced = svc.executeTool('highlight_squares', {
        squares: ['f7'],
        color: 'red',
      });
      expect(replaced.ok).toBe(true);
      expect(replaced.appliedAnnotations?.highlights).toEqual([
        { square: 'f7', color: 'red' },
      ]);

      // Explicit replace:false merges
      const merged = svc.executeTool('highlight_squares', {
        squares: ['c4'],
        color: 'yellow',
        replace: false,
      });
      expect(merged.ok).toBe(true);
      expect(merged.appliedAnnotations?.highlights).toEqual([
        { square: 'f7', color: 'red' },
        { square: 'c4', color: 'yellow' },
      ]);

      const badSq = svc.executeTool('highlight_squares', {
        squares: ['e4', 'z9'],
        color: 'red',
      });
      expect(badSq.ok).toBe(false);
      expect(badSq.message).toContain('z9');

      const badColor = svc.executeTool('highlight_squares', {
        squares: ['e4'],
        color: 'purple',
      });
      expect(badColor.ok).toBe(false);
      expect(badColor.message).toContain('purple');
    });

    it('validates draw_arrows and rejects identical or out-of-bounds squares', () => {
      const svc = new ChessService();

      const okRes = svc.executeTool('draw_arrows', {
        arrows: [{ from: 'g1', to: 'f3', color: 'yellow' }],
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.appliedAnnotations?.arrows).toEqual([
        { from: 'g1', to: 'f3', color: 'yellow' },
      ]);

      const sameSq = svc.executeTool('draw_arrows', {
        arrows: [{ from: 'e4', to: 'e4' }],
      });
      expect(sameSq.ok).toBe(false);

      const invalidSq = svc.executeTool('draw_arrows', {
        arrows: [{ from: 'e4', to: 'i5' }],
      });
      expect(invalidSq.ok).toBe(false);
    });

    it('validates demonstrate_line without mutating the real board, returns durationMs (M9), and catches illegal moves', () => {
      const svc = new ChessService();
      svc.playMove('e4');
      svc.playMove('e5');
      const fenBefore = svc.getFen();

      const okRes = svc.executeTool('demonstrate_line', {
        moves: ['2. Sf3', 'Sc6', '3. Lc4', 'Lc5'],
        returnToCurrent: true,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.demonstration?.moves).toEqual(['Nf3', 'Nc6', 'Bc4', 'Bc5']);
      expect(okRes.demonstration?.movesDe).toEqual(['Sf3', 'Sc6', 'Lc4', 'Lc5']);
      expect(okRes.demonstration?.fens).toHaveLength(4);
      expect(okRes.demonstration?.startFen).toBe(fenBefore);
      expect(okRes.demonstration?.returnToCurrent).toBe(true);
      expect(okRes.durationMs).toBeGreaterThan(3000);
      expect(svc.getFen()).toBe(fenBefore);
      expect(svc.getPly()).toBe(2);

      const badRes = svc.executeTool('demonstrate_line', {
        moves: ['Sf3', 'Ke1'],
      });
      expect(badRes.ok).toBe(false);
      expect(badRes.message).toContain('Illegaler Zug');
      expect(badRes.message).toContain('Ke1');
      expect(svc.getFen()).toBe(fenBefore);
    });

    it('supports startBeforeLastMove and fromPly in demonstrate_line (R4) and clears stale annotations (R15)', () => {
      const svc = new ChessService();
      svc.loadMoves(['e4', 'e5', 'Nf3', 'd5', 'Nxe5', 'Bd6', 'd4', 'dxe4', 'Nc3', 'Nf6', 'Bg5', 'O-O', 'Nxe4'], 13);
      const fenBeforeBlunder = svc.getActiveFens()[12]; // position before 7. Nxe4??
      const fenAfterBlunder = svc.getFen();

      // Pre-existing highlight before preview
      svc.executeTool('highlight_squares', { squares: ['e4'], color: 'red' });
      expect(svc.getAnnotations().highlights).toHaveLength(1);

      // R4: startBeforeLastMove validates White's better move Qd2 from ply 12!
      const demo = svc.executeTool('demonstrate_line', {
        moves: ['Qd2', 'Nbd7', 'O-O-O'],
        startBeforeLastMove: true,
      });
      expect(demo.ok).toBe(true);
      expect(demo.demonstration?.startFen).toBe(fenBeforeBlunder);
      expect(demo.demonstration?.moves).toEqual(['Qd2', 'Nbd7', 'O-O-O']);
      expect(demo.demonstration?.movesDe).toEqual(['Dd2', 'Sbd7', '0-0-0']);
      expect(svc.getFen()).toBe(fenAfterBlunder); // real board untouched

      // R15: stale pre-preview highlights were cleared, so a preview arrow does not resurface e4!
      expect(demo.clearAnnotations).toBe(true);
      expect(svc.getAnnotations().highlights).toEqual([]);
      const arrow = svc.executeTool('draw_arrows', {
        arrows: [{ from: 'd1', to: 'd2', color: 'green' }],
      });
      expect(arrow.appliedAnnotations?.highlights).toEqual([]);
      expect(arrow.appliedAnnotations?.arrows).toHaveLength(1);

      // R4: explicit fromPly works from any earlier ply (e.g. ply 3 before 2... d5?!)
      const fromPlyDemo = svc.executeTool('demonstrate_line', {
        moves: ['Nc6', 'Bc4'],
        fromPly: 3,
      });
      expect(fromPlyDemo.ok).toBe(true);
      expect(fromPlyDemo.demonstration?.startFen).toBe(svc.getActiveFens()[3]);
      expect(fromPlyDemo.demonstration?.movesDe).toEqual(['Sc6', 'Lc4']);

      // Invalid fromPly rejected cleanly
      const badFromPly = svc.executeTool('demonstrate_line', {
        moves: ['e4'],
        fromPly: 99,
      });
      expect(badFromPly.ok).toBe(false);
    });

    it('validates play_move, clears annotations (M3), allows advancing along existing game (R14), and blocks destructive overwrite (M8)', () => {
      const svc = new ChessService();
      svc.executeTool('highlight_squares', { squares: ['f3'], color: 'green' });
      svc.executeTool('draw_arrows', { arrows: [{ from: 'g1', to: 'f3', color: 'green' }] });

      const bad = svc.executeTool('play_move', { move: 'e5' });
      expect(bad.ok).toBe(false);
      expect(bad.message).toContain('Illegaler Zug');
      expect(svc.getPly()).toBe(0);

      const good = svc.executeTool('play_move', { move: 'Sf3' });
      expect(good.ok).toBe(true);
      expect(good.playedMove?.sanEn).toBe('Nf3');
      expect(good.playedMove?.sanDe).toBe('Sf3');
      expect(good.clearAnnotations).toBe(true);
      expect(good.appliedAnnotations).toEqual({ highlights: [], arrows: [] });
      expect(svc.getAnnotations()).toEqual({ highlights: [], arrows: [] });
      expect(svc.getPly()).toBe(1);

      svc.playMove('e5');
      svc.playMove('e4');
      svc.playMove('Nc6');
      expect(svc.getHistory().map((m) => m.sanEn)).toEqual(['Nf3', 'e5', 'e4', 'Nc6']);

      svc.jumpToPly(1);
      // M8: Different move that would truncate future history is blocked
      const blocked = svc.executeTool('play_move', { move: 'd5' });
      expect(blocked.ok).toBe(false);
      expect(blocked.message).toContain('demonstrate_line');
      expect(svc.getHistory().map((m) => m.sanEn)).toEqual(['Nf3', 'e5', 'e4', 'Nc6']);
      expect(svc.getPly()).toBe(1);

      // R14: Playing the EXACT next recorded move ('e5') advances cleanly without overwriting history!
      const advanced = svc.executeTool('play_move', { move: 'e5' });
      expect(advanced.ok).toBe(true);
      expect(advanced.playedMove?.sanEn).toBe('e5');
      expect(svc.getPly()).toBe(2);
      expect(svc.getHistory().map((m) => m.sanEn)).toEqual(['Nf3', 'e5', 'e4', 'Nc6']);
    });

    it('clears annotations via clear_annotations', () => {
      const svc = new ChessService();
      svc.executeTool('highlight_squares', { squares: ['e4'], color: 'green' });
      svc.executeTool('draw_arrows', { arrows: [{ from: 'e2', to: 'e4', color: 'green' }] });
      expect(svc.getAnnotations().highlights).toHaveLength(1);
      expect(svc.getAnnotations().arrows).toHaveLength(1);

      const cleared = svc.executeTool('clear_annotations', {});
      expect(cleared.ok).toBe(true);
      expect(cleared.clearAnnotations).toBe(true);
      expect(svc.getAnnotations()).toEqual({ highlights: [], arrows: [] });
    });

    it('validates square helper accurately', () => {
      expect(isValidSquare('a1')).toBe(true);
      expect(isValidSquare('H8')).toBe(true);
      expect(isValidSquare('a9')).toBe(false);
      expect(isValidSquare('i1')).toBe(false);
      expect(isValidSquare('')).toBe(false);
    });
  });
});
