import { Chess } from 'chess.js';
import type { Square } from 'chess.js';
import type {
  BoardOrientation,
  LichessJudgmentGlyph,
  LichessJudgmentName,
  LichessPlayerInfo,
  LichessPlyAnalysis,
  LoadedLichessGame,
  PieceColor,
} from '../types/chess';
import { convertLineToGermanSan, toGermanSan } from './sanGerman';

const LICHESS_EXPORT_BASE = 'https://lichess.org/game/export';
const DEFAULT_TIMEOUT_MS = 8000;
const GAME_ID_RE = /^[a-zA-Z0-9]{8,12}$/;
const UCI_MOVE_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

const JUDGMENT_GLYPH: Record<LichessJudgmentName, LichessJudgmentGlyph> = {
  Inaccuracy: '?!',
  Mistake: '?',
  Blunder: '??',
};

export interface ParsedLichessUrl {
  /** Normalized 8-character Lichess game ID */
  id: string;
  /** Optional explicit orientation from `/white` or `/black` URL suffix */
  orientation?: BoardOrientation;
  /** Optional 0-based ply from `#<ply>` hash anchor */
  startPly?: number;
}

export type ParseLichessUrlResult =
  | { ok: true; parsed: ParsedLichessUrl }
  | { ok: false; error: string };

export interface FetchLichessGameOptions {
  /** Optional user's Lichess username for case-insensitive color matching & auto-orientation */
  lichessUsername?: string;
  /** Optional request timeout in ms (default 8000) */
  timeoutMs?: number;
  /** Optional external AbortSignal */
  signal?: AbortSignal;
  /** Injectable fetch implementation for unit tests */
  fetchImpl?: typeof fetch;
}

interface RawLichessPlayer {
  user?: {
    name?: string;
    id?: string;
  };
  rating?: number;
  aiLevel?: number;
}

interface RawLichessAnalysisEntry {
  eval?: number;
  mate?: number;
  best?: string;
  variation?: string;
  judgment?: {
    name?: string;
    comment?: string;
  };
}

interface RawLichessGameResponse {
  id?: string;
  variant?: string;
  speed?: string;
  status?: string;
  winner?: 'white' | 'black';
  players?: {
    white?: RawLichessPlayer;
    black?: RawLichessPlayer;
  };
  opening?: {
    eco?: string;
    name?: string;
  };
  moves?: string;
  analysis?: RawLichessAnalysisEntry[];
}

export class LichessImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LichessImportError';
  }
}

/**
 * Parses and normalizes a Lichess game URL or ID into its canonical 8-character game ID.
 * Supports:
 * - `https://lichess.org/game/<8|12>`
 * - `https://lichess.org/game/export/<8|12>`
 * - `https://lichess.org/<8|12>[/white|/black][#ply]`
 * - bare 8-char or 12-char alphanumeric IDs
 */
export function parseLichessGameUrlDetailed(rawInput: string): ParseLichessUrlResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Bitte gib eine Lichess-Partie-URL ein (z. B. https://lichess.org/game/94acWBXe).',
    };
  }

  // Bare 8-char or 12-char game ID
  if (!trimmed.includes('/') && !trimmed.includes('.')) {
    if (GAME_ID_RE.test(trimmed)) {
      return { ok: true, parsed: { id: trimmed.slice(0, 8) } };
    }
    return {
      ok: false,
      error: 'Ungültige Lichess-Partie-ID. Erwartet wird eine URL wie https://lichess.org/game/94acWBXe.',
    };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return {
      ok: false,
      error: 'Ungültige URL. Bitte füge einen vollständigen Lichess-Partie-Link ein.',
    };
  }

  const host = url.hostname.toLowerCase();
  if (host !== 'lichess.org' && host !== 'www.lichess.org' && !host.endsWith('.lichess.org')) {
    return {
      ok: false,
      error: 'Bitte gib einen Link von lichess.org ein (z. B. https://lichess.org/game/94acWBXe).',
    };
  }

  const segments = url.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return {
      ok: false,
      error: 'Die URL enthält keine Lichess-Partie-ID.',
    };
  }

  const first = segments[0].toLowerCase();
  if (first === 'study') {
    return {
      ok: false,
      error:
        'Lichess-Studien werden derzeit noch nicht unterstützt – bitte füge einen direkten Partie-Link ein (z. B. https://lichess.org/game/…).',
    };
  }
  if (['broadcast', 'training', 'tournament', 'swiss', 'analysis', 'editor', 'paste', 'tv'].includes(first) || first.startsWith('@')) {
    return {
      ok: false,
      error:
        'Dieser Lichess-Link verweist auf keine einzelne Partie. Bitte öffne die Partie auf Lichess und kopiere den Partie-Link.',
    };
  }

  let candidateId: string | undefined;
  let orientationSegment: string | undefined;

  if (first === 'game') {
    if (segments[1]?.toLowerCase() === 'export') {
      candidateId = segments[2];
    } else {
      candidateId = segments[1];
      orientationSegment = segments[2]?.toLowerCase();
    }
  } else {
    candidateId = segments[0];
    orientationSegment = segments[1]?.toLowerCase();
  }

  // Strip optional `.pgn` / `.json` suffix on `/game/export/<id>.pgn`
  if (candidateId) {
    candidateId = candidateId.replace(/\.(pgn|json)$/i, '');
  }

  if (!candidateId || !GAME_ID_RE.test(candidateId)) {
    return {
      ok: false,
      error: 'Konnte keine gültige Lichess-Partie-ID (8–12 Zeichen) in der URL erkennen.',
    };
  }

  const parsed: ParsedLichessUrl = {
    // Critical: Lichess /game/export rejects 12-char player-token IDs with 404; always use first 8 chars
    id: candidateId.slice(0, 8),
  };

  if (orientationSegment === 'white' || orientationSegment === 'black') {
    parsed.orientation = orientationSegment;
  }

  if (url.hash) {
    const hashNum = Number(url.hash.replace(/^#/, ''));
    if (Number.isInteger(hashNum) && hashNum >= 0) {
      parsed.startPly = hashNum;
    }
  }

  return { ok: true, parsed };
}

/** Convenience wrapper returning `ParsedLichessUrl` or `null` if invalid. */
export function parseLichessGameUrl(rawInput: string): ParsedLichessUrl | null {
  const result = parseLichessGameUrlDetailed(rawInput);
  return result.ok ? result.parsed : null;
}

function extractPlayerInfo(raw: RawLichessPlayer | undefined, fallbackLabel: string): LichessPlayerInfo {
  if (raw?.user?.name) {
    return {
      name: raw.user.name,
      ...(typeof raw.rating === 'number' ? { rating: raw.rating } : {}),
    };
  }
  if (typeof raw?.aiLevel === 'number') {
    return { name: `Stockfish Level ${raw.aiLevel}` };
  }
  return {
    name: fallbackLabel,
    ...(typeof raw?.rating === 'number' ? { rating: raw.rating } : {}),
  };
}

function uciToSanOnFen(fen: string, uci: string): { sanEn: string; sanDe: string } | undefined {
  const match = UCI_MOVE_RE.exec(uci.trim());
  if (!match) return undefined;
  try {
    const chess = new Chess(fen);
    const moved = chess.move({
      from: match[1] as Square,
      to: match[2] as Square,
      promotion: match[3] as 'q' | 'r' | 'b' | 'n' | undefined,
    });
    return moved ? { sanEn: moved.san, sanDe: toGermanSan(moved.san) } : undefined;
  } catch {
    return undefined;
  }
}

function isJudgmentName(value: unknown): value is LichessJudgmentName {
  return value === 'Inaccuracy' || value === 'Mistake' || value === 'Blunder';
}

/**
 * Fetches a public Lichess game via JSON export (no auth required, CORS `*`),
 * replays its mainline with `chess.js`, converts server analysis (`analysis[]`)
 * best moves & variations into German SAN, and matches the optional user handle.
 */
export async function fetchLichessGame(
  urlOrId: string,
  options: FetchLichessGameOptions = {},
): Promise<LoadedLichessGame> {
  const parsedResult = parseLichessGameUrlDetailed(urlOrId);
  if (!parsedResult.ok) {
    throw new LichessImportError(parsedResult.error);
  }

  const { id, orientation: urlOrientation, startPly: urlStartPly } = parsedResult.parsed;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new LichessImportError('Netzwerkzugriff (fetch) ist in dieser Umgebung nicht verfügbar.');
  }

  if (options.signal?.aborted) {
    throw new LichessImportError('Ladevorgang abgebrochen.');
  }

  const exportUrl =
    `${LICHESS_EXPORT_BASE}/${encodeURIComponent(id)}` +
    '?pgnInJson=true&evals=true&opening=true&clocks=false&literate=true';

  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });

  let data: RawLichessGameResponse;
  // R13: Keep the timeout & external AbortSignal active across BOTH headers AND body read!
  try {
    let response: Response;
    try {
      response = await fetchFn(exportUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch {
      if (options.signal?.aborted) {
        throw new LichessImportError('Ladevorgang abgebrochen.');
      }
      if (timedOut) {
        throw new LichessImportError(
          'Zeitüberschreitung beim Laden von Lichess. Bitte versuche es erneut.',
        );
      }
      throw new LichessImportError(
        'Lichess konnte nicht erreicht werden. Bitte prüfe deine Internetverbindung und versuche es erneut.',
      );
    }

    if (response.status === 404) {
      throw new LichessImportError(
        `Lichess-Partie „${id}“ wurde nicht gefunden. Bitte prüfe den Link oder ob die Partie öffentlich ist.`,
      );
    }
    if (response.status === 429) {
      throw new LichessImportError(
        'Lichess hat die Anfrage vorübergehend begrenzt (Rate-Limit). Bitte warte einen Moment.',
      );
    }
    if (!response.ok) {
      throw new LichessImportError(
        `Lichess-Export fehlgeschlagen (HTTP ${response.status}). Bitte versuche es später erneut.`,
      );
    }

    // Race body reading against abort signal in case a mock or stream ignores controller.signal on .text()
    const abortRace = new Promise<never>((_, reject) => {
      if (controller.signal.aborted) {
        reject(new Error('aborted'));
        return;
      }
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });

    let bodyText: string;
    try {
      bodyText = await Promise.race([response.text(), abortRace]);
    } catch {
      if (options.signal?.aborted) {
        throw new LichessImportError('Ladevorgang abgebrochen.');
      }
      if (timedOut) {
        throw new LichessImportError(
          'Zeitüberschreitung beim Lesen der Lichess-Antwort. Bitte versuche es erneut.',
        );
      }
      throw new LichessImportError('Die Antwort von Lichess konnte nicht gelesen werden.');
    }

    try {
      data = JSON.parse(bodyText) as RawLichessGameResponse;
    } catch {
      throw new LichessImportError('Die Antwort von Lichess konnte nicht gelesen werden.');
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onOuterAbort);
  }

  if (data.variant && data.variant !== 'standard') {
    throw new LichessImportError(
      `Die Schachvariante „${data.variant}“ wird nicht unterstützt – Tutor 2 unterstützt aktuell Standard-Schach.`,
    );
  }

  const rawMoveTokens = (data.moves ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const chess = new Chess();
  const movesEn: string[] = [];
  const fensBeforeMove: string[] = [];

  for (const token of rawMoveTokens) {
    const fenBefore = chess.fen();
    try {
      const moved = chess.move(token);
      if (!moved) break;
      fensBeforeMove.push(fenBefore);
      movesEn.push(moved.san);
    } catch {
      break;
    }
  }

  const analysis: Record<number, LichessPlyAnalysis> = {};
  if (Array.isArray(data.analysis)) {
    for (let i = 0; i < Math.min(data.analysis.length, movesEn.length); i++) {
      const rawEntry = data.analysis[i];
      if (!rawEntry || typeof rawEntry !== 'object') continue;

      const ply = i + 1;
      const fenBefore = fensBeforeMove[i];
      const plyAnalysis: LichessPlyAnalysis = { ply };

      if (typeof rawEntry.eval === 'number') {
        plyAnalysis.evalCp = rawEntry.eval;
      }
      if (typeof rawEntry.mate === 'number') {
        plyAnalysis.mate = rawEntry.mate;
      }
      if (typeof rawEntry.best === 'string' && rawEntry.best.trim()) {
        plyAnalysis.bestUci = rawEntry.best.trim();
        const bestSan = uciToSanOnFen(fenBefore, plyAnalysis.bestUci);
        if (bestSan) {
          plyAnalysis.bestSanEn = bestSan.sanEn;
          plyAnalysis.bestSanDe = bestSan.sanDe;
        }
      }
      if (typeof rawEntry.variation === 'string' && rawEntry.variation.trim()) {
        const varEn = rawEntry.variation.trim().split(/\s+/).filter(Boolean);
        if (varEn.length > 0) {
          plyAnalysis.variationEn = varEn;
          plyAnalysis.variationDe = convertLineToGermanSan(varEn);
          if (!plyAnalysis.bestSanEn) {
            plyAnalysis.bestSanEn = varEn[0];
          }
          if (!plyAnalysis.bestSanDe) {
            plyAnalysis.bestSanDe = plyAnalysis.variationDe[0];
          }
        }
      }
      if (rawEntry.judgment && isJudgmentName(rawEntry.judgment.name)) {
        plyAnalysis.judgment = {
          name: rawEntry.judgment.name,
          glyph: JUDGMENT_GLYPH[rawEntry.judgment.name],
          comment: rawEntry.judgment.comment?.trim() ?? '',
        };
      }

      analysis[ply] = plyAnalysis;
    }
  }

  const white = extractPlayerInfo(data.players?.white, 'Weiß');
  const black = extractPlayerInfo(data.players?.black, 'Schwarz');

  const normalizedUser = options.lichessUsername?.trim().toLowerCase();
  let userColor: PieceColor | undefined;
  if (normalizedUser) {
    if (white.name.toLowerCase() === normalizedUser) {
      userColor = 'w';
    } else if (black.name.toLowerCase() === normalizedUser) {
      userColor = 'b';
    }
  }

  const initialOrientation: BoardOrientation =
    userColor === 'b'
      ? 'black'
      : userColor === 'w'
        ? 'white'
        : urlOrientation ?? 'white';

  const canonicalId = (data.id && data.id.slice(0, 8)) || id;
  const winner: PieceColor | undefined =
    data.winner === 'white' ? 'w' : data.winner === 'black' ? 'b' : undefined;
  const initialPly =
    urlStartPly !== undefined ? Math.max(0, Math.min(urlStartPly, movesEn.length)) : undefined;

  return {
    id: canonicalId,
    url: `https://lichess.org/${canonicalId}`,
    white,
    black,
    ...(data.speed ? { speed: data.speed } : {}),
    ...(data.status ? { status: data.status } : {}),
    ...(winner ? { winner } : {}),
    ...(data.opening?.name ? { openingNameEn: data.opening.name } : {}),
    ...(data.opening?.eco ? { openingEco: data.opening.eco } : {}),
    movesEn,
    analysis,
    ...(userColor ? { userColor } : {}),
    initialOrientation,
    ...(initialPly !== undefined ? { initialPly } : {}),
  };
}
