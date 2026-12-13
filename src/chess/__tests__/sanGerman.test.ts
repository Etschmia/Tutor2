import { describe, expect, it } from 'vitest';
import {
  convertLineToEnglishSan,
  convertLineToGermanSan,
  formatMoveList,
  normalizeFenKey,
  normalizeFenNoEpKey,
  toEnglishSan,
  toGermanSan,
} from '../sanGerman';

describe('sanGerman', () => {
  it('converts standard piece moves bidirectionally', () => {
    expect(toGermanSan('Nf3')).toBe('Sf3');
    expect(toGermanSan('Bc4')).toBe('Lc4');
    expect(toGermanSan('Qd1')).toBe('Dd1');
    expect(toGermanSan('Re1')).toBe('Te1');
    expect(toGermanSan('Ke1')).toBe('Ke1');

    expect(toEnglishSan('Sf3')).toBe('Nf3');
    expect(toEnglishSan('Lc4')).toBe('Bc4');
    expect(toEnglishSan('Dd1')).toBe('Qd1');
    expect(toEnglishSan('Te1')).toBe('Re1');
    expect(toEnglishSan('Ke1')).toBe('Ke1');
  });

  it('preserves pawn moves and lowercase file letters (e.g. b4, d4, bxc5)', () => {
    expect(toGermanSan('e4')).toBe('e4');
    expect(toGermanSan('b4')).toBe('b4');
    expect(toGermanSan('d4')).toBe('d4');
    expect(toGermanSan('bxc5')).toBe('bxc5');
    expect(toGermanSan('dxe5')).toBe('dxe5');

    expect(toEnglishSan('b4')).toBe('b4');
    expect(toEnglishSan('d4')).toBe('d4');
    expect(toEnglishSan('bxc5')).toBe('bxc5');
  });

  it('handles captures, disambiguation, checks, and checkmates', () => {
    expect(toGermanSan('Nbd2')).toBe('Sbd2');
    expect(toGermanSan('R1xe5+')).toBe('T1xe5+');
    expect(toGermanSan('Qxf7#')).toBe('Dxf7#');
    expect(toGermanSan('Bxf2+')).toBe('Lxf2+');

    expect(toEnglishSan('Sbd2')).toBe('Nbd2');
    expect(toEnglishSan('T1xe5+')).toBe('R1xe5+');
    expect(toEnglishSan('Dxf7#')).toBe('Qxf7#');
    expect(toEnglishSan('Lxf2+')).toBe('Bxf2+');
  });

  it('handles pawn promotions with checks and checkmates', () => {
    expect(toGermanSan('e8=Q')).toBe('e8=D');
    expect(toGermanSan('e8=Q+')).toBe('e8=D+');
    expect(toGermanSan('exd8=N#')).toBe('exd8=S#');
    expect(toGermanSan('a1=R')).toBe('a1=T');
    expect(toGermanSan('c8=B')).toBe('c8=L');

    expect(toEnglishSan('e8=D')).toBe('e8=Q');
    expect(toEnglishSan('e8=D+')).toBe('e8=Q+');
    expect(toEnglishSan('exd8=S#')).toBe('exd8=N#');
    expect(toEnglishSan('a1=T')).toBe('a1=R');
    expect(toEnglishSan('c8=L')).toBe('c8=B');
  });

  it('handles kingside and queenside castling with checks/mates', () => {
    expect(toGermanSan('O-O')).toBe('0-0');
    expect(toGermanSan('O-O-O')).toBe('0-0-0');
    expect(toGermanSan('O-O+')).toBe('0-0+');
    expect(toGermanSan('O-O-O#')).toBe('0-0-0#');

    expect(toEnglishSan('0-0')).toBe('O-O');
    expect(toEnglishSan('0-0-0')).toBe('O-O-O');
    expect(toEnglishSan('0-0+')).toBe('O-O+');
    expect(toEnglishSan('0-0-0#')).toBe('O-O-O#');
    expect(toEnglishSan('o-o')).toBe('O-O');
  });

  it('handles null/undefined/empty inputs defensively', () => {
    expect(toGermanSan(null)).toBe('');
    expect(toGermanSan(undefined)).toBe('');
    expect(toGermanSan('   ')).toBe('');
    expect(toEnglishSan(null)).toBe('');
    expect(toEnglishSan('')).toBe('');
  });

  it('converts move lines and formats numbered move lists', () => {
    const en = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O'];
    const de = convertLineToGermanSan(en);
    expect(de).toEqual(['e4', 'e5', 'Sf3', 'Sc6', 'Lc4', 'Lc5', '0-0']);
    expect(convertLineToEnglishSan(de)).toEqual(en);
    expect(formatMoveList(de)).toBe('1. e4 e5 2. Sf3 Sc6 3. Lc4 Lc5 4. 0-0');
    expect(formatMoveList(['e5', 'Sf3'], 2)).toBe('1... e5 2. Sf3');
  });

  it('normalizes FEN strings to transposition-safe EPD keys', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    expect(normalizeFenKey(fen)).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3');
    expect(normalizeFenNoEpKey(fen)).toBe(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
    );
  });
});
