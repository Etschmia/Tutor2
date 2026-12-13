import { Chess } from 'chess.js';
import type { PieceColor, TrapInfo } from '../types/chess';
import {
  convertLineToGermanSan,
  normalizeFenKey,
  normalizeFenNoEpKey,
  toGermanSan,
} from './sanGerman';

const RESULT_TOKEN_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;
const RESULT_NOTE_RE = /^(1-0|0-1|1\/2-1\/2)\b/;
const BAD_NAGS = new Set(['$2', '$4', '$6']); // ?, ??, ?!

interface ParsedMoveToken {
  san: string;
  bad: boolean;
}

interface PlayedTrapPosition {
  ply: number;
  fenBefore: string;
  fenAfter: string;
  sanEn: string;
  color: PieceColor;
  bad: boolean;
}

interface IndexedTrapEntry {
  trap: TrapInfo;
  /** Whether this index entry matches BEFORE the trigger move or AFTER it was played */
  phase: 'before_trigger' | 'after_trigger';
}

/**
 * Parses the movetext of a single PGN game into mainline SAN moves and comments,
 * stripping headers, semicolon line comments, and nested variations `(...)`.
 */
export function parsePgnMovetext(pgnText: string): {
  moves: ParsedMoveToken[];
  comments: string[];
} {
  const lines = pgnText
    .split('\n')
    .filter((line) => !/^\s*\[.*\]\s*$/.test(line))
    .map((line) => line.replace(/;.*$/, ''));

  let text = lines.join(' ');

  // Replace `{ ... }` comments with placeholders so parentheses inside comments
  // do not interfere with nested variation removal.
  const rawComments: string[] = [];
  text = text.replace(/\{([^}]*)\}/g, (_, comment: string) => {
    rawComments.push(comment.trim());
    return ` \u0000${rawComments.length - 1}\u0000 `;
  });

  // Remove nested variations `(...)` from innermost outward
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(/\([^()]*\)/g, ' ');
  }

  // Extract surviving mainline comments
  const comments: string[] = [];
  text = text.replace(/\u0000(\d+)\u0000/g, (_, idx: string) => {
    comments.push(rawComments[Number(idx)]);
    return ' ';
  });

  const moves: ParsedMoveToken[] = [];
  for (let token of text.split(/\s+/)) {
    if (!token) continue;
    token = token.replace(/^\d+\.(\.\.)?/, '');
    if (!token || RESULT_TOKEN_RE.test(token)) continue;
    if (/^\$\d+$/.test(token)) {
      if (BAD_NAGS.has(token) && moves.length > 0) {
        moves[moves.length - 1].bad = true;
      }
      continue;
    }
    const annotation = token.match(/[?!]+$/)?.[0] ?? '';
    const san = token.slice(0, token.length - annotation.length);
    if (!san) continue;
    moves.push({ san, bad: annotation.startsWith('?') });
  }

  return { moves, comments };
}

function parseHeaders(pgnText: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const headerRe = /\[(\w+)\s+"([^"]*)"\]/g;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(pgnText)) !== null) {
    headers[match[1]] = match[2];
  }
  return headers;
}

function buildTrapTitle(headers: Record<string, string>, index: number): string {
  const opening = headers.Opening?.trim();
  const chapter = headers.ChapterName?.trim();
  const white = headers.White?.trim();
  const black = headers.Black?.trim();

  if (opening && white && black && white !== '?' && black !== '?') {
    return `${opening} (${white} – ${black})`;
  }
  if (opening) return opening;
  if (chapter) return chapter;
  if (white && black) return `${white} – ${black}`;
  return `Eröffnungsfalle #${index + 1}`;
}

function buildDescription(
  comments: string[],
  headers: Record<string, string>,
  sideToBenefit: PieceColor,
  triggerDe: string,
  refutationDe: string[],
): string {
  const narrative = [...comments].reverse().find((c) => c && !RESULT_NOTE_RE.test(c));
  if (narrative) return narrative;

  const winnerLabel = sideToBenefit === 'w' ? 'Weiß' : 'Schwarz';
  const refStr = refutationDe.slice(0, 4).join(' ');
  const ecoPart = headers.ECO ? ` [${headers.ECO}]` : '';
  if (refStr) {
    return `Bekannte Falle${ecoPart}: Nach ${triggerDe} gewinnt ${winnerLabel} mit ${refStr}.`;
  }
  return `Bekannte Falle${ecoPart} für ${winnerLabel} nach ${triggerDe}.`;
}

export interface TrapsIndex {
  readonly gameCount: number;
  readonly positionCount: number;
  findTraps(fen: string): TrapInfo[];
}

/**
 * Parses a PGN traps collection (such as `public/data/traps.pgn`) into an
 * O(1) FEN-indexed lookup structure matching both pre-trigger and post-trigger
 * tactical trap positions.
 */
export function parseTrapsPgn(pgnContent: string): TrapsIndex {
  const normalized = pgnContent.replace(/\r\n?/g, '\n');
  const rawGames = normalized.split(/\n[ \t]*\n(?=\s*\[Event )/);

  const exactIndex = new Map<string, IndexedTrapEntry[]>();
  const noEpIndex = new Map<string, IndexedTrapEntry[]>();
  let gameCount = 0;

  const addEntry = (fen: string, entry: IndexedTrapEntry) => {
    const exactKey = normalizeFenKey(fen);
    const list = exactIndex.get(exactKey) ?? [];
    const duplicate = list.some(
      (e) =>
        e.trap.triggerMoveEn === entry.trap.triggerMoveEn &&
        e.trap.refutationMovesEn[0] === entry.trap.refutationMovesEn[0] &&
        e.phase === entry.phase,
    );
    if (!duplicate) {
      list.push(entry);
      exactIndex.set(exactKey, list);
    }

    const noEpKey = normalizeFenNoEpKey(fen);
    if (noEpKey !== exactKey) {
      const noEpList = noEpIndex.get(noEpKey) ?? [];
      if (
        !noEpList.some(
          (e) =>
            e.trap.triggerMoveEn === entry.trap.triggerMoveEn &&
            e.trap.refutationMovesEn[0] === entry.trap.refutationMovesEn[0] &&
            e.phase === entry.phase,
        )
      ) {
        noEpList.push(entry);
        noEpIndex.set(noEpKey, noEpList);
      }
    }
  };

  for (let gIdx = 0; gIdx < rawGames.length; gIdx++) {
    const rawGame = rawGames[gIdx].trim();
    if (!rawGame) continue;

    const headers = parseHeaders(rawGame);
    const result = headers.Result ?? '';
    if (result !== '1-0' && result !== '0-1') continue;

    const { moves, comments } = parsePgnMovetext(rawGame);
    if (moves.length < 2) continue;

    const chess = new Chess();
    const positions: PlayedTrapPosition[] = [];

    for (let i = 0; i < moves.length; i++) {
      const fenBefore = chess.fen();
      try {
        const moved = chess.move(moves[i].san);
        if (!moved) break;
        positions.push({
          ply: i + 1,
          fenBefore,
          fenAfter: chess.fen(),
          sanEn: moved.san,
          color: moved.color as PieceColor,
          bad: moves[i].bad,
        });
      } catch {
        break;
      }
    }

    if (positions.length < 2) continue;
    gameCount++;

    const sideToBenefit: PieceColor = result === '1-0' ? 'w' : 'b';
    const loserColor: PieceColor = sideToBenefit === 'w' ? 'b' : 'w';
    const loserIndices = positions
      .map((pos, idx) => ({ pos, idx }))
      .filter(({ pos }) => pos.color === loserColor);

    if (loserIndices.length === 0) continue;

    // Prefer explicitly annotated bad moves (?/??/?!), otherwise take the loser's
    // last 2 moves (which typically spring the opening trap right before refutation).
    const annotated = loserIndices.filter(({ pos }) => pos.bad);
    const critical = annotated.length > 0 ? annotated : loserIndices.slice(-2);

    const baseTitle = buildTrapTitle(headers, gIdx);

    for (const { pos, idx } of critical) {
      const refutationSlice = positions.slice(idx + 1, idx + 7);
      if (refutationSlice.length === 0) continue;

      const refutationEn = refutationSlice.map((p) => p.sanEn);
      const refutationDe = convertLineToGermanSan(refutationEn);
      const triggerEn = pos.sanEn;
      const triggerDe = toGermanSan(triggerEn);
      const description = buildDescription(
        comments,
        headers,
        sideToBenefit,
        triggerDe,
        refutationDe,
      );

      // 1. Position BEFORE the loser's blunder/trigger move (warning about tempting trap)
      const beforeTrap: TrapInfo = {
        id: `trap-${gIdx}-${pos.ply}-pre`,
        name: baseTitle,
        description,
        sideToBenefit,
        matchedPly: pos.ply - 1,
        triggerMoveEn: triggerEn,
        triggerMoveDe: triggerDe,
        refutationMovesEn: refutationEn,
        refutationMovesDe: refutationDe,
        isImmediate: true,
      };
      addEntry(pos.fenBefore, { trap: beforeTrap, phase: 'before_trigger' });

      // 2. Position AFTER the loser played the blunder move (immediate refutation available!)
      const afterTrap: TrapInfo = {
        id: `trap-${gIdx}-${pos.ply}-post`,
        name: baseTitle,
        description,
        sideToBenefit,
        matchedPly: pos.ply,
        triggerMoveEn: triggerEn,
        triggerMoveDe: triggerDe,
        refutationMovesEn: refutationEn,
        refutationMovesDe: refutationDe,
        isImmediate: true,
      };
      addEntry(pos.fenAfter, { trap: afterTrap, phase: 'after_trigger' });
    }
  }

  return {
    gameCount,
    positionCount: exactIndex.size,
    findTraps(fen: string): TrapInfo[] {
      if (!fen) return [];
      const exactKey = normalizeFenKey(fen);
      const hits =
        exactIndex.get(exactKey) ?? noEpIndex.get(normalizeFenNoEpKey(fen)) ?? [];

      // Prioritize already-sprung traps ('after_trigger') so immediate refutations appear first
      const sorted = [...hits].sort((a, b) => {
        if (a.phase !== b.phase) {
          return a.phase === 'after_trigger' ? -1 : 1;
        }
        return b.trap.matchedPly - a.trap.matchedPly;
      });

      return sorted.slice(0, 5).map((e) => e.trap);
    },
  };
}

class LocalTrapsDb {
  private index: TrapsIndex | null = null;
  private loadPromise: Promise<void> | null = null;

  get isLoaded(): boolean {
    return this.index !== null;
  }

  get stats(): { gameCount: number; positionCount: number } {
    return {
      gameCount: this.index?.gameCount ?? 0,
      positionCount: this.index?.positionCount ?? 0,
    };
  }

  /** Parses and indexes PGN text directly (for tests or pre-fetched content). */
  loadFromPgn(pgnText: string): void {
    this.index = parseTrapsPgn(pgnText);
  }

  /** Fetches and parses `public/data/traps.pgn` once in the browser. */
  async load(url?: string): Promise<void> {
    if (this.index) return;
    if (this.loadPromise) return this.loadPromise;

    const base =
      typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
        ? import.meta.env.BASE_URL
        : '/';
    const targetUrl = url ?? `${base.replace(/\/$/, '')}/data/traps.pgn`;

    this.loadPromise = (async () => {
      try {
        const res = await fetch(targetUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading traps.pgn from ${targetUrl}`);
        }
        const text = await res.text();
        this.index = parseTrapsPgn(text);
      } catch (err) {
        this.loadPromise = null;
        throw err;
      }
    })();

    return this.loadPromise;
  }

  /** Finds active opening traps matching the given FEN. */
  findTraps(fen: string): TrapInfo[] {
    if (!this.index) return [];
    return this.index.findTraps(fen);
  }

  clear(): void {
    this.index = null;
    this.loadPromise = null;
  }
}

export const trapsDb = new LocalTrapsDb();

export function createTrapsDb(pgnText?: string): LocalTrapsDb {
  const db = new LocalTrapsDb();
  if (pgnText) db.loadFromPgn(pgnText);
  return db;
}
