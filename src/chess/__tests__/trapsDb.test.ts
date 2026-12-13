import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { createTrapsDb, createTrapsDbFromJson, parsePgnMovetext, type RawTrapsMap } from '../trapsDb';

const TRAPS_JSON_PATH = path.resolve(process.cwd(), 'public', 'data', 'traps.json');

describe('trapsDb (H6 Stockfish-verified traps)', () => {
  const verifiedJson = JSON.parse(fs.readFileSync(TRAPS_JSON_PATH, 'utf-8')) as RawTrapsMap;
  const verifiedDb = createTrapsDbFromJson(verifiedJson);

  it('parses PGN movetext while stripping nested variations and extracting ? / ?? annotations (not bare ?!)', () => {
    const sample = `
[Event "Test"]
1. e4 e5 2. Nf3 d6 3. Bc4 Bg4?! (3... Be7 4. d4) 4. Nc3 g6? 5. Nxe5 $4 Bxd1 {Légal-Falle!} 1-0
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
    expect(parsed.moves[5].bad).toBe(false); // Bg4?! not treated as blunder
    expect(parsed.moves[7].bad).toBe(true); // g6?
    expect(parsed.moves[8].bad).toBe(true); // Nxe5 $4
    expect(parsed.comments).toEqual(['Légal-Falle!']);
  });

  it('reports ZERO false traps after 1. e4, 1. e4 e5, and 1. e4 e5 2. Sf3 Sc6 3. Lc4 Lc5', () => {
    const c1 = new Chess();
    c1.move('e4');
    expect(verifiedDb.findTraps(c1.fen())).toEqual([]);

    const c2 = new Chess();
    c2.move('e4');
    c2.move('e5');
    expect(verifiedDb.findTraps(c2.fen())).toEqual([]);

    const c3 = new Chess();
    for (const m of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) c3.move(m);
    expect(verifiedDb.findTraps(c3.fen())).toEqual([]);
  });

  it('uses clean German opening titles without raw online player handles', () => {
    expect(verifiedDb.isLoaded).toBe(true);
    expect(verifiedDb.stats.positionCount).toBeGreaterThan(200);

    const allTraps = Object.values(verifiedJson).flat();
    for (const trap of allTraps) {
      expect(trap.name).not.toMatch(/AsphaltBoy|Wall\)|–/);
      expect(['potential', 'triggered']).toContain(trap.status);
    }
  });

  it('distinguishes potential (before trigger) vs triggered (after trigger) traps cleanly', () => {
    // Verified game 2 in traps.pgn (Bird's Opening: From's Gambit):
    // 1. f4 e5 2. fxe5 d6 3. exd6 Bxd6 4. Nf3 Nf6 5. d4 Ne4 6. c4 O-O 7. e3 Re8 8. Qc2 Bg4 9. h3 Qh4+ 10. Nxh4?? Bg3+ 11. Qf2 Bxf2#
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
      'd4',
      'Ne4',
      'c4',
      'O-O',
      'e3',
      'Re8',
      'Qc2',
      'Bg4',
      'h3',
      'Qh4+',
    ]) {
      chess.move(m);
    }

    // Position BEFORE 10. Nxh4 -> 'potential'
    const potentialHits = verifiedDb.findTraps(chess.fen());
    expect(potentialHits.length).toBeGreaterThan(0);
    const pot = potentialHits.find((t) => t.triggerMoveEn === 'Nxh4');
    expect(pot).toBeDefined();
    expect(pot?.status).toBe('potential');
    expect(pot?.isImmediate).toBe(false);
    expect(pot?.sideToBenefit).toBe('b');
    expect(pot?.triggerMoveDe).toBe('Sxh4');
    expect(pot?.refutationMovesDe[0]).toBe('Lg3+');

    // Position AFTER 10. Nxh4 -> 'triggered'
    chess.move('Nxh4');
    const triggeredHits = verifiedDb.findTraps(chess.fen());
    expect(triggeredHits.length).toBeGreaterThan(0);
    const trig = triggeredHits.find((t) => t.triggerMoveEn === 'Nxh4');
    expect(trig).toBeDefined();
    expect(trig?.status).toBe('triggered');
    expect(trig?.isImmediate).toBe(true);
    expect(trig?.refutationMovesEn[0]).toBe('Bg3+');
    expect(trig?.refutationDe).toContain('Lg3+');
  });

  it('supports direct PGN parsing fallback with potential/triggered statuses', () => {
    const pgn = `
[Event "Légal"]
[Result "1-0"]
[Opening "Philidor-Verteidigung"]

1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1? 6. Bxf7+ Ke7 7. Nd5# 1-0
`;
    const db = createTrapsDb(pgn);
    const chess = new Chess();
    for (const m of ['e4', 'e5', 'Nf3', 'd6', 'Bc4', 'Bg4', 'Nc3', 'g6', 'Nxe5']) chess.move(m);
    const before = db.findTraps(chess.fen());
    expect(before[0]?.status).toBe('potential');
    expect(before[0]?.triggerMoveDe).toBe('Lxd1');

    chess.move('Bxd1');
    const after = db.findTraps(chess.fen());
    expect(after[0]?.status).toBe('triggered');
    expect(after[0]?.refutationMovesDe).toEqual(['Lxf7+', 'Ke7', 'Sd5#']);
  });
});
