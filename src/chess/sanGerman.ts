/**
 * Bidirectional German <-> English Standard Algebraic Notation (SAN) conversion
 * and FEN/EPD normalization helpers.
 *
 * Piece mapping:
 *   N (Knight) <-> S (Springer)
 *   B (Bishop) <-> L (Läufer)
 *   R (Rook)   <-> T (Turm)
 *   Q (Queen)  <-> D (Dame)
 *   K (King)   <-> K (König)
 *
 * Castling:
 *   O-O   <-> 0-0
 *   O-O-O <-> 0-0-0
 */

const EN_TO_DE_PIECE: Record<string, string> = {
  N: 'S',
  B: 'L',
  R: 'T',
  Q: 'D',
  K: 'K',
};

const DE_TO_EN_PIECE: Record<string, string> = {
  S: 'N',
  L: 'B',
  T: 'R',
  D: 'Q',
  K: 'K',
};

const CASTLING_EN_RE = /^(O-O-O|O-O)([+#?!]*)$/;
const CASTLING_DE_RE = /^(0-0-0|0-0|o-o-o|o-o)([+#?!]*)$/;

/**
 * Converts English SAN (e.g. "Nf3", "Bc4+", "e8=Q#", "O-O")
 * to German SAN (e.g. "Sf3", "Lc4+", "e8=D#", "0-0").
 */
export function toGermanSan(san: string | null | undefined): string {
  if (!san) return '';
  const trimmed = san.trim();
  if (!trimmed) return '';

  const castlingMatch = CASTLING_EN_RE.exec(trimmed);
  if (castlingMatch) {
    const castle = castlingMatch[1] === 'O-O-O' ? '0-0-0' : '0-0';
    return `${castle}${castlingMatch[2]}`;
  }

  let result = trimmed;

  // Leading piece letter (uppercase only; lowercase b..h are pawn files)
  const first = result[0];
  if (first && first in EN_TO_DE_PIECE) {
    result = EN_TO_DE_PIECE[first] + result.slice(1);
  }

  // Promotion suffix, e.g. e8=Q+, exd8=N#
  result = result.replace(/=([NBRQK])/g, (_, piece: string) => `=${EN_TO_DE_PIECE[piece] ?? piece}`);

  return result;
}

/**
 * Converts German SAN (e.g. "Sf3", "Lc4+", "e8=D#", "0-0")
 * to English SAN (e.g. "Nf3", "Bc4+", "e8=Q#", "O-O").
 * Already-English SAN inputs pass through unchanged.
 */
export function toEnglishSan(san: string | null | undefined): string {
  if (!san) return '';
  const trimmed = san.trim();
  if (!trimmed) return '';

  const castlingMatch = CASTLING_DE_RE.exec(trimmed);
  if (castlingMatch) {
    const castle = castlingMatch[1].length === 5 ? 'O-O-O' : 'O-O';
    return `${castle}${castlingMatch[2]}`;
  }

  let result = trimmed;

  // Leading German piece letter (uppercase only)
  const first = result[0];
  if (first && first in DE_TO_EN_PIECE) {
    result = DE_TO_EN_PIECE[first] + result.slice(1);
  }

  // Promotion suffix, e.g. e8=D+, exd8=S#
  result = result.replace(/=([SLTDK])/g, (_, piece: string) => `=${DE_TO_EN_PIECE[piece] ?? piece}`);

  return result;
}

/** Converts an array of English SAN moves to German SAN. */
export function convertLineToGermanSan(movesEn: readonly string[]): string[] {
  return movesEn.map((m) => toGermanSan(m));
}

/** Converts an array of German SAN moves to English SAN. */
export function convertLineToEnglishSan(movesDe: readonly string[]): string[] {
  return movesDe.map((m) => toEnglishSan(m));
}

/**
 * Formats a sequence of moves (German or English SAN) with move numbers,
 * e.g. ["e4", "e5", "Sf3", "Sc6"] -> "1. e4 e5 2. Sf3 Sc6".
 */
export function formatMoveList(moves: readonly string[], startPly = 1): string {
  if (moves.length === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < moves.length; i++) {
    const ply = startPly + i;
    const moveNumber = Math.ceil(ply / 2);
    const isWhite = ply % 2 === 1;
    if (isWhite) {
      parts.push(`${moveNumber}. ${moves[i]}`);
    } else if (i === 0) {
      parts.push(`${moveNumber}... ${moves[i]}`);
    } else {
      parts.push(moves[i]);
    }
  }
  return parts.join(' ');
}

/**
 * Normalizes a FEN string to its 4-field transposition-safe EPD key:
 * `<piece-placement> <active-color> <castling> <en-passant>`.
 */
export function normalizeFenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

/**
 * Fallback FEN key with en-passant normalized to '-', for compatibility with
 * FEN sources that include phantom en-passant squares when no capture is legal.
 */
export function normalizeFenNoEpKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 3) return parts.join(' ');
  return `${parts[0]} ${parts[1]} ${parts[2]} -`;
}
