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
const BAD_NAGS = new Set(['$2', '$4']); // ? and ?? (not bare ?!)
const MIN_POTENTIAL_PLY = 4; // Avoid noisy pre-trigger traps on ply 1 (1. e4) or ply 2 (1. e4 e5)

/** Pre-verified JSON format written by `scripts/verify-traps.mjs` into `public/data/traps.json`. */
export type RawTrapsMap = Record<string, TrapInfo[]>;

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

  const rawComments: string[] = [];
  text = text.replace(/\{([^}]*)\}/g, (_, comment: string) => {
    rawComments.push(comment.trim());
    return ` \u0000${rawComments.length - 1}\u0000 `;
  });

  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(/\([^()]*\)/g, ' ');
  }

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
    moves.push({ san, bad: annotation === '?' || annotation === '??' });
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

function buildDescription(
  comments: string[],
  sideToBenefit: PieceColor,
  triggerDe: string,
  refutationDe: string[],
  status: 'potential' | 'triggered',
): string {
  const narrative = [...comments].reverse().find((c) => c && !RESULT_NOTE_RE.test(c));
  if (narrative) return narrative;

  const winnerLabel = sideToBenefit === 'w' ? 'Weiß' : 'Schwarz';
  const refStr = refutationDe.slice(0, 4).join(' ');
  if (status === 'triggered') {
    return refStr
      ? `Falle wurde gerade nach ${triggerDe} ausgelöst – jetzt stark für ${winnerLabel}: ${refStr}.`
      : `Falle wurde gerade nach ${triggerDe} ausgelöst (${winnerLabel} steht auf Gewinn).`;
  }
  return refStr
    ? `Mögliche Falle für ${winnerLabel}, falls ${triggerDe} gespielt wird – Widerlegung: ${refStr}.`
    : `Mögliche Falle für ${winnerLabel}, falls ${triggerDe} gespielt wird.`;
}

function sortAndLimitTraps(traps: readonly TrapInfo[]): TrapInfo[] {
  return [...traps]
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'triggered' ? -1 : 1;
      }
      return b.matchedPly - a.matchedPly;
    })
    .slice(0, 5);
}

export interface TrapsIndex {
  readonly gameCount: number;
  readonly positionCount: number;
  findTraps(fen: string): TrapInfo[];
}

/**
 * Builds an O(1) lookup index from the Stockfish-verified `public/data/traps.json` payload.
 */
export function buildTrapsIndexFromJson(raw: RawTrapsMap): TrapsIndex {
  const exactIndex = new Map<string, TrapInfo[]>();
  const noEpIndex = new Map<string, TrapInfo[]>();
  const gameIds = new Set<string>();

  for (const [epd, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const normalizedEntries: TrapInfo[] = entries.map((t) => {
      const gamePrefix = t.id.split('-').slice(0, 2).join('-');
      gameIds.add(gamePrefix);
      const status: 'potential' | 'triggered' =
        t.status === 'triggered' || t.status === 'potential'
          ? t.status
          : t.isImmediate
            ? 'triggered'
            : 'potential';
      const refutationDe =
        t.refutationDe ??
        (t.refutationMovesDe.length > 0 ? t.refutationMovesDe.slice(0, 4).join(' ') : undefined);
      return {
        ...t,
        status,
        refutationDe,
        isImmediate: status === 'triggered',
      };
    });

    const exactKey = normalizeFenKey(epd);
    exactIndex.set(exactKey, normalizedEntries);

    const noEpKey = normalizeFenNoEpKey(epd);
    if (noEpKey !== exactKey && !noEpIndex.has(noEpKey)) {
      noEpIndex.set(noEpKey, normalizedEntries);
    }
  }

  return {
    gameCount: gameIds.size,
    positionCount: exactIndex.size,
    findTraps(fen: string): TrapInfo[] {
      if (!fen) return [];
      const exactKey = normalizeFenKey(fen);
      const hits =
        exactIndex.get(exactKey) ?? noEpIndex.get(normalizeFenNoEpKey(fen)) ?? [];
      return sortAndLimitTraps(hits);
    },
  };
}

/**
 * Parses a PGN traps collection into an O(1) FEN-indexed lookup structure.
 * Used as fallback and for custom PGN unit tests; in production the app loads
 * the Stockfish-verified `public/data/traps.json` via `trapsDb.load()`.
 */
export function parseTrapsPgn(pgnContent: string): TrapsIndex {
  const normalized = pgnContent.replace(/\r\n?/g, '\n');
  const rawGames = normalized.split(/\n[ \t]*\n(?=\s*\[Event )/);

  const exactIndex = new Map<string, TrapInfo[]>();
  const noEpIndex = new Map<string, TrapInfo[]>();
  let gameCount = 0;

  const addEntry = (fen: string, trap: TrapInfo) => {
    const exactKey = normalizeFenKey(fen);
    const list = exactIndex.get(exactKey) ?? [];
    const duplicate = list.some(
      (e) =>
        e.triggerMoveEn === trap.triggerMoveEn &&
        e.refutationMovesEn[0] === trap.refutationMovesEn[0] &&
        e.status === trap.status,
    );
    if (!duplicate) {
      list.push(trap);
      exactIndex.set(exactKey, list);
    }

    const noEpKey = normalizeFenNoEpKey(fen);
    if (noEpKey !== exactKey) {
      const noEpList = noEpIndex.get(noEpKey) ?? [];
      if (
        !noEpList.some(
          (e) =>
            e.triggerMoveEn === trap.triggerMoveEn &&
            e.refutationMovesEn[0] === trap.refutationMovesEn[0] &&
            e.status === trap.status,
        )
      ) {
        noEpList.push(trap);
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

    // Only use explicitly annotated bad moves (?/??) when parsing unverified PGN directly;
    // unannotated games fall back to the loser's final move before refutation.
    const annotated = loserIndices.filter(({ pos }) => pos.bad);
    const critical = annotated.length > 0 ? annotated : loserIndices.slice(-1);

    const baseTitle = headers.Opening?.trim() || `Eröffnungsfalle #${gIdx + 1}`;

    for (const { pos, idx } of critical) {
      const refutationSlice = positions.slice(idx + 1, idx + 7);
      if (refutationSlice.length === 0) continue;

      const refutationEn = refutationSlice.map((p) => p.sanEn);
      const refutationDeList = convertLineToGermanSan(refutationEn);
      const refutationDe = refutationDeList.slice(0, 4).join(' ');
      const triggerEn = pos.sanEn;
      const triggerDe = toGermanSan(triggerEn);

      if (pos.ply - 1 >= MIN_POTENTIAL_PLY) {
        addEntry(pos.fenBefore, {
          id: `trap-${gIdx}-${pos.ply}-potential`,
          name: baseTitle,
          description: buildDescription(
            comments,
            sideToBenefit,
            triggerDe,
            refutationDeList,
            'potential',
          ),
          sideToBenefit,
          matchedPly: pos.ply - 1,
          status: 'potential',
          triggerMoveEn: triggerEn,
          triggerMoveDe: triggerDe,
          refutationMovesEn: refutationEn,
          refutationMovesDe: refutationDeList,
          refutationDe,
          isImmediate: false,
        });
      }

      if (pos.ply >= 3) {
        addEntry(pos.fenAfter, {
          id: `trap-${gIdx}-${pos.ply}-triggered`,
          name: baseTitle,
          description: buildDescription(
            comments,
            sideToBenefit,
            triggerDe,
            refutationDeList,
            'triggered',
          ),
          sideToBenefit,
          matchedPly: pos.ply,
          status: 'triggered',
          triggerMoveEn: triggerEn,
          triggerMoveDe: triggerDe,
          refutationMovesEn: refutationEn,
          refutationMovesDe: refutationDeList,
          refutationDe,
          isImmediate: true,
        });
      }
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
      return sortAndLimitTraps(hits);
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

  /** Loads a Stockfish-verified traps JSON map directly (preferred for production & tests). */
  loadFromJson(raw: RawTrapsMap): void {
    this.index = buildTrapsIndexFromJson(raw);
  }

  /** Parses and indexes raw PGN text directly (fallback & custom PGN tests). */
  loadFromPgn(pgnText: string): void {
    this.index = parseTrapsPgn(pgnText);
  }

  /**
   * Fetches and caches the Stockfish-verified `public/data/traps.json` once in the browser
   * (with automatic fallback to `public/data/traps.pgn` if a custom `.pgn` URL is supplied).
   */
  async load(url?: string): Promise<void> {
    if (this.index) return;
    if (this.loadPromise) return this.loadPromise;

    const base =
      typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
        ? import.meta.env.BASE_URL
        : '/';
    const targetUrl = url ?? `${base.replace(/\/$/, '')}/data/traps.json`;

    this.loadPromise = (async () => {
      try {
        const res = await fetch(targetUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading traps database from ${targetUrl}`);
        }
        if (targetUrl.endsWith('.pgn')) {
          const text = await res.text();
          this.index = parseTrapsPgn(text);
        } else {
          const data = (await res.json()) as RawTrapsMap;
          this.index = buildTrapsIndexFromJson(data);
        }
      } catch (err) {
        this.loadPromise = null;
        throw err;
      }
    })();

    return this.loadPromise;
  }

  /** Finds Stockfish-verified opening traps matching the given FEN. */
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

export function createTrapsDbFromJson(raw: RawTrapsMap): LocalTrapsDb {
  const db = new LocalTrapsDb();
  db.loadFromJson(raw);
  return db;
}
