import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { createOpeningsDb, type RawOpeningsMap } from '../openingsDb';

const OPENINGS_JSON_PATH = path.resolve(process.cwd(), 'public', 'data', 'openings.json');

describe('openingsDb', () => {
  const raw = JSON.parse(fs.readFileSync(OPENINGS_JSON_PATH, 'utf-8')) as RawOpeningsMap;
  const db = createOpeningsDb(raw);

  it('loads over 3,500 ECO openings from public/data/openings.json', () => {
    expect(db.isLoaded).toBe(true);
    expect(db.size).toBeGreaterThan(3500);
  });

  it('contains zero remaining untranslated core English chess terms (including Old/Game) across all 3,865 German names (N5 + R18)', () => {
    const englishLeakRe =
      /\b(Pawn|Knight|Bishop|Rook|Queen|King|Delayed|Exchange|Poisoned|Accepted|Declined|Deferred|Countergambit|Variation|Defense|Attack|Opening|Old|Game)\b/;
    const leaks = Object.values(raw)
      .map(([, nameDe]) => nameDe)
      .filter((nameDe) => englishLeakRe.test(nameDe));
    expect(leaks).toEqual([]);
  });

  it('recognizes iconic openings with German names and ECO codes', () => {
    const chess = new Chess();
    for (const m of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) chess.move(m);
    const italian = db.lookup(chess.fen());
    expect(italian).not.toBeNull();
    expect(italian?.eco).toBe('C50');
    expect(italian?.nameDe).toBe('Italienische Partie: Giuoco Piano');
    expect(italian?.nameEn).toBe('Italian Game: Giuoco Piano');
  });

  it('is transposition-safe across different move orders reaching the same position', () => {
    const a = new Chess();
    for (const m of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) a.move(m);

    const b = new Chess();
    for (const m of ['e4', 'e5', 'Bc4', 'Bc5', 'Nf3', 'Nc6']) b.move(m);

    const openA = db.lookup(a.fen());
    const openB = db.lookup(b.fen());
    expect(openA).not.toBeNull();
    expect(openA?.nameDe).toBe(openB?.nameDe);
    expect(openA?.eco).toBe(openB?.eco);
  });

  it('retains the deepest recognized opening via lookupHistory after leaving book', () => {
    const chess = new Chess();
    const fens = [chess.fen()];
    for (const m of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'a4', 'a5', 'h4', 'h5']) {
      chess.move(m);
      fens.push(chess.fen());
    }
    const deepest = db.lookupHistory(fens);
    expect(deepest).not.toBeNull();
    expect(deepest?.nameDe).toContain('Italienische Partie');
  });
});
