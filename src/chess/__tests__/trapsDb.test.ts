import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { createTrapsDb, parsePgnMovetext } from '../trapsDb';

const TRAPS_PGN_PATH = path.resolve(process.cwd(), 'public', 'data', 'traps.pgn');

describe('trapsDb', () => {
  it('parses PGN movetext while stripping nested variations and extracting bad-move annotations', () => {
    const sample = `
[Event "Test"]
1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 (3... Be7 4. d4) 4. Nc3 g6? 5. Nxe5 $4 Bxd1 {Légal-Falle!} 1-0
`;
    const parsed = parsePgnMovetext(sample);
    expect(parsed.moves.map((m) => m.san)).toEqual([
      'e4',
      'e5',
      'Nf3',
      'd6',
      'Bc4',
      'Bg4',
      'Nc3',
      'g6',
      'Nxe5',
      'Bxd1',
    ]);
    expect(parsed.moves[7].bad).toBe(true); // g6?
    expect(parsed.moves[8].bad).toBe(true); // Nxe5 $4
    expect(parsed.comments).toEqual(['Légal-Falle!']);
  });

  it('loads public/data/traps.pgn and matches real opening traps before and after trigger move', () => {
    const pgnText = fs.readFileSync(TRAPS_PGN_PATH, 'utf-8');
    const db = createTrapsDb(pgnText);

    expect(db.isLoaded).toBe(true);
    expect(db.stats.gameCount).toBeGreaterThan(150);
    expect(db.stats.positionCount).toBeGreaterThan(200);

    // Game 1 in traps.pgn: 1. f4 e5 2. fxe5 d6 3. exd6 Bxd6 4. Nf3 Nf6 5. Nc3 O-O 6. e4 Re8 7. d3 Ng4 8. Be2 Nxh2 9. Nxh2 Bg3+ 10. Kf1 Qd4
    const chess = new Chess();
    for (const m of [
      'f4',
      'e5',
      'fxe5',
      'd6',
      'exd6',
      'Bxd6',
      'Nf3',
      'Nf6',
      'Nc3',
      'O-O',
      'e4',
      'Re8',
      'd3',
      'Ng4',
      'Be2',
      'Nxh2',
    ]) {
      chess.move(m);
    }

    // Position BEFORE 9. Nxh2 (White blunder)
    const trapsBefore = db.findTraps(chess.fen());
    expect(trapsBefore.length).toBeGreaterThan(0);
    expect(trapsBefore[0].sideToBenefit).toBe('b');
    expect(trapsBefore[0].triggerMoveEn).toBe('Nxh2');
    expect(trapsBefore[0].triggerMoveDe).toBe('Sxh2');
    expect(trapsBefore[0].refutationMovesDe[0]).toBe('Lg3+');

    // Position AFTER 9. Nxh2 (Black can immediately play 9... Lg3+!)
    chess.move('Nxh2');
    const trapsAfter = db.findTraps(chess.fen());
    expect(trapsAfter.length).toBeGreaterThan(0);
    expect(trapsAfter[0].refutationMovesEn[0]).toBe('Bg3+');
    expect(trapsAfter[0].isImmediate).toBe(true);
  });
});
