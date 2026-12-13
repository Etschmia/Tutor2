import type {
  BoardOrientation,
  BriefingReason,
  ExplorerMove,
  MoveRecord,
  OpeningInfo,
  PieceColor,
  PositionBriefing,
  SkillLevel,
  StockfishEval,
  TrapInfo,
} from '../types/chess';
import type { ExplorerRatingPreset } from '../types/live';
import type { ChessService } from './chessService';
import type { ExplorerResult, LichessExplorerClient } from './lichessExplorer';
import type { OpeningsDatabase } from './openingsDb';
import { formatMoveList } from './sanGerman';
import { analyzeMoveQuality, type StockfishClient } from './stockfishClient';
import type { TrapsIndex } from './trapsDb';

const DEFAULT_EXPLORER_GRACE_MS = 350;

export interface PositionBriefingInput {
  fen: string;
  turn: PieceColor;
  ply: number;
  lastMove: MoveRecord | null;
  historySanDe: string[];
  historySanEn: string[];
  opening: OpeningInfo | null;
  stockfish: StockfishEval | null;
  explorerMoves: ExplorerMove[];
  explorerPoolLabel?: string;
  traps: TrapInfo[];
  skillLevel: SkillLevel;
  reason?: BriefingReason;
  boardOrientation?: BoardOrientation;
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
}

export interface BuildBriefingDeps {
  chess: ChessService;
  openings?: Pick<OpeningsDatabase, 'lookupHistory'>;
  traps?: Pick<TrapsIndex, 'findTraps'>;
  stockfish?: Pick<StockfishClient, 'evaluateSafe'>;
  explorer?: Pick<LichessExplorerClient, 'getMoves'>;
}

export interface BuildBriefingOptions {
  skillLevel: SkillLevel;
  ratingPreset?: ExplorerRatingPreset;
  lichessToken?: string;
  previousEval?: StockfishEval | null;
  /** Optional FEN of the position immediately preceding the last move (auto-derived from `chess.getActiveFens()` if omitted). */
  previousFen?: string;
  /** Invoked immediately as soon as Stockfish finishes (never waiting for Lichess Explorer) so callers can cache evals right away (M2). */
  onStockfishEval?: (fen: string, evalResult: StockfishEval) => void;
  /** Maximum ms to wait for Lichess Explorer AFTER Stockfish resolves (default: 350 ms, M2). */
  explorerGraceMs?: number;
  /** Why this briefing was generated (M4). */
  reason?: BriefingReason;
  /** Player's current board perspective (M4). */
  boardOrientation?: BoardOrientation;
  movetimeMs?: number;
  includeStockfish?: boolean;
  includeExplorer?: boolean;
  signal?: AbortSignal;
}

/** Formats a White-perspective Stockfish evaluation into a compact German string (e.g. "+0.4", "-2.1", "Matt in 3 (Weiß)"). */
export function formatEvalScore(scoreCp: number | null, mate: number | null): string {
  if (mate !== null) {
    if (mate === 0) return 'Schachmatt';
    const winner = mate > 0 ? 'Weiß' : 'Schwarz';
    return `Matt in ${Math.abs(mate)} (${winner})`;
  }
  if (scoreCp === null) return 'unbekannt';
  const pawns = scoreCp / 100;
  const sign = pawns > 0 ? '+' : '';
  return `${sign}${pawns.toFixed(1)}`;
}

/** Formats the briefing trigger reason into an unambiguous German label for the tutor (M4). */
export function formatBriefingReason(reason: BriefingReason | undefined, ply: number): string | null {
  switch (reason) {
    case 'user_move':
      return 'Nutzerzug';
    case 'tutor_move':
      return 'Tutorzug';
    case 'navigate':
      return ply === 0
        ? 'Zurückgeblättert zur Grundstellung (kein neuer Zug)'
        : `In der Zugliste navigiert zu Halbzug ${ply} (kein neuer Zug)`;
    case 'reset':
      return 'Neue Partie (Neustart)';
    case 'skill_change':
      return 'Niveau geändert';
    case 'session_start':
      return 'Sitzungsstart (aktueller Brettstand)';
    case 'reconnect':
      return 'Wiederverbunden (aktueller Brettstand)';
    default:
      return null;
  }
}

/**
 * Formats a compact, structured silent Board->Tutor briefing text (`PLAN.md` Section 4A)
 * so Gemini Live knows the exact reason, board perspective, move, opening, engine truth,
 * practical replies, and Stockfish-verified traps without hallucinating tactics.
 */
export function formatBriefingSummary(input: PositionBriefingInput): string {
  const lines: string[] = [];
  const turnLabel = input.turn === 'w' ? 'Weiß' : 'Schwarz';
  const levelLabel = input.skillLevel === 'beginner' ? 'Einsteiger' : 'Fortgeschritten';
  const reasonLabel = formatBriefingReason(input.reason, input.ply);

  const headerParts = [
    `Halbzug ${input.ply}`,
    `Am Zug: ${turnLabel}`,
    `Niveau: ${levelLabel}`,
    ...(reasonLabel ? [`Anlass: ${reasonLabel}`] : []),
  ];
  lines.push(`[BRETT-UPDATE | ${headerParts.join(' | ')}]`);

  if (input.boardOrientation) {
    const orientLabel = input.boardOrientation === 'white' ? 'Weiß (unten)' : 'Schwarz (unten)';
    lines.push(`Spieler-Perspektive: ${orientLabel}`);
  }

  if (input.reason === 'reset' || (!input.lastMove && input.ply === 0)) {
    lines.push('Stellung: Grundstellung (Partiebeginn)');
  } else if (input.lastMove) {
    const mover = input.lastMove.color === 'w' ? 'Weiß' : 'Schwarz';
    const prefix =
      input.reason === 'navigate'
        ? 'Letzter Zug bis zu dieser Stelle'
        : input.reason === 'tutor_move'
          ? 'Tutorzug'
          : input.reason === 'user_move'
            ? 'Nutzerzug'
            : 'Letzter Zug';
    lines.push(
      `${prefix}: ${mover} spielte ${input.lastMove.sanDe} (EN: ${input.lastMove.sanEn}, ${input.lastMove.from}→${input.lastMove.to})`,
    );
  }

  if (input.historySanDe.length > 0) {
    lines.push(`Zugfolge (DE): ${formatMoveList(input.historySanDe)}`);
  }

  lines.push(`FEN: ${input.fen}`);

  const statusFlags: string[] = [];
  if (input.isCheckmate) statusFlags.push('SCHACHMATT');
  else if (input.isCheck) statusFlags.push('SCHACH');
  if (input.isStalemate) statusFlags.push('PATT');
  else if (input.isDraw) statusFlags.push('REMIS');
  if (statusFlags.length > 0) {
    lines.push(`Status: ${statusFlags.join(', ')}`);
  }

  if (input.opening) {
    const enNote =
      input.opening.nameEn && input.opening.nameEn !== input.opening.nameDe
        ? ` / ${input.opening.nameEn}`
        : '';
    lines.push(`Eröffnung: ${input.opening.nameDe} [${input.opening.eco}]${enNote}`);
  }

  if (input.stockfish) {
    const scoreStr = formatEvalScore(input.stockfish.scoreCp, input.stockfish.mate);
    const topMoves = input.stockfish.bestMoves
      .slice(0, 3)
      .map((m) => `${m.sanDe} (${formatEvalScore(m.scoreCp, m.mate)})`)
      .join(', ');

    lines.push(
      `Stockfish (Tiefe ${input.stockfish.depth}): Bewertung ${scoreStr} (aus weißer Sicht)${
        topMoves ? ` | Top-Züge für ${turnLabel}: ${topMoves}` : ''
      }`,
    );

    if (input.stockfish.isBlunder || input.stockfish.isMistake) {
      const severity = input.stockfish.isBlunder ? 'PATZER-HINWEIS' : 'FEHLER-HINWEIS';
      const detail =
        input.stockfish.blunderHint ??
        `Bewertungsverlust von ${input.stockfish.evalDropCp ?? 0} cp.`;
      lines.push(`${severity}: ${detail}`);
    }
  }

  if (input.explorerMoves.length > 0) {
    const pool = input.explorerPoolLabel ? ` (${input.explorerPoolLabel})` : '';
    const moveSummary = input.explorerMoves
      .slice(0, 4)
      .map((m) => `${m.sanDe} ${Math.round(m.playRate * 100)}%`)
      .join(', ');
    lines.push(`Praxis-Züge${pool}: ${moveSummary}`);
  }

  // H6: Clearly distinguish already-triggered traps vs potential traps
  if (input.traps.length > 0) {
    for (const trap of input.traps.slice(0, 2)) {
      const winner = trap.sideToBenefit === 'w' ? 'Weiß' : 'Schwarz';
      const triggerDe = trap.triggerMoveDe ?? trap.triggerMoveEn ?? '';
      const triggerEn = trap.triggerMoveEn ? ` (${trap.triggerMoveEn})` : '';
      const refStr =
        trap.refutationDe ??
        (trap.refutationMovesDe.length > 0 ? trap.refutationMovesDe.slice(0, 4).join(' ') : '');

      if (trap.status === 'triggered') {
        const playedPart = triggerDe ? ` Gerade gespielt: ${triggerDe}${triggerEn}.` : '';
        const strongPart = refStr ? ` Jetzt stark: ${refStr}.` : '';
        lines.push(`FALLE AUSGELÖST (${winner} profitiert): ${trap.name}.${playedPart}${strongPart}`);
      } else {
        const triggerPart = triggerDe ? `, falls ${triggerDe}${triggerEn} gespielt wird` : '';
        const refPart = refStr ? ` Widerlegung wäre: ${refStr}.` : '';
        lines.push(`MÖGLICHE FALLE (${winner} profitiert${triggerPart}): ${trap.name}.${refPart}`);
      }
    }
  }

  return lines.join('\n');
}

/** Creates a `PositionBriefing` object including its formatted `summaryText`. */
export function createPositionBriefing(input: PositionBriefingInput): PositionBriefing {
  return {
    fen: input.fen,
    turn: input.turn,
    ply: input.ply,
    lastMove: input.lastMove,
    historySanDe: input.historySanDe,
    historySanEn: input.historySanEn,
    opening: input.opening,
    stockfish: input.stockfish,
    explorerMoves: input.explorerMoves,
    traps: input.traps,
    skillLevel: input.skillLevel,
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
    ...(input.boardOrientation !== undefined ? { boardOrientation: input.boardOrientation } : {}),
    isCheck: input.isCheck,
    isCheckmate: input.isCheckmate,
    isStalemate: input.isStalemate,
    isDraw: input.isDraw,
    summaryText: formatBriefingSummary(input),
  };
}

/**
 * Waits for `explorerPromise` for at most `graceMs` milliseconds so slow or offline
 * Lichess Explorer responses never delay briefings or drop Stockfish results (M2).
 */
async function settleExplorerWithinGrace(
  explorerPromise: Promise<ExplorerResult>,
  graceMs: number,
): Promise<ExplorerResult> {
  const empty: ExplorerResult = { moves: [], source: 'fallback', poolLabel: '' };
  if (graceMs <= 0) return empty;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<ExplorerResult>((resolve) => {
    timer = setTimeout(() => resolve(empty), graceMs);
  });

  try {
    return await Promise.race([explorerPromise.catch(() => empty), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Assembles a complete `PositionBriefing` for the current board state in `ChessService`:
 * - Runs Stockfish WASM and Lichess Explorer concurrently.
 * - Fires `onStockfishEval` IMMEDIATELY when Stockfish finishes (never blocked by Lichess).
 * - If `previousEval` is missing for a newly played move, quickly backfills the previous
 *   position's evaluation so blunders (e.g. 1. f3 e5 2. g4) are never silently swallowed.
 * - Caps Lichess wait to `explorerGraceMs` (default 350 ms) after Stockfish finishes.
 */
export async function buildPositionBriefing(
  deps: BuildBriefingDeps,
  options: BuildBriefingOptions,
): Promise<PositionBriefing> {
  const fen = deps.chess.getFen();
  const turn = deps.chess.getTurn();
  const ply = deps.chess.getPly();
  const lastMove = deps.chess.getLastMove();
  const activeHistory = deps.chess.getActiveHistory();
  const activeFens = deps.chess.getActiveFens();
  const historySanDe = activeHistory.map((m) => m.sanDe);
  const historySanEn = activeHistory.map((m) => m.sanEn);
  const status = deps.chess.getGameStatus();

  const opening = deps.openings ? deps.openings.lookupHistory(activeFens) : null;
  const traps = deps.traps ? deps.traps.findTraps(fen) : [];

  const includeStockfish = options.includeStockfish ?? true;
  const includeExplorer = options.includeExplorer ?? true;
  const explorerGraceMs = options.explorerGraceMs ?? DEFAULT_EXPLORER_GRACE_MS;

  // Start Lichess Explorer in parallel immediately (with its own abort controller so grace-timeout can cancel)
  const explorerController = new AbortController();
  const onOuterAbort = () => explorerController.abort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });

  const explorerPromise: Promise<ExplorerResult> =
    includeExplorer && deps.explorer && !status.isGameOver
      ? deps.explorer.getMoves(fen, {
          skillLevel: options.skillLevel,
          ratingPreset: options.ratingPreset,
          lichessToken: options.lichessToken,
          signal: explorerController.signal,
        })
      : Promise.resolve({ moves: [], source: 'fallback', poolLabel: '' });

  // Run Stockfish evaluation and report it immediately via `onStockfishEval` (M2)
  let stockfish: StockfishEval | null = null;
  if (includeStockfish && deps.stockfish) {
    stockfish = await deps.stockfish.evaluateSafe(fen, {
      movetimeMs: options.movetimeMs,
      previousEval: options.previousEval,
      lastMoveColor: lastMove?.color,
      signal: options.signal,
    });

    if (stockfish) {
      // M2: Cache immediately before any fallback or Lichess wait!
      options.onStockfishEval?.(fen, stockfish);

      // M2: If previousEval was missing for a played move, backfill it quickly so blunders never get dropped
      const previousFen =
        options.previousFen ?? (activeFens.length >= 2 ? activeFens[activeFens.length - 2] : undefined);
      const shouldBackfillPrev =
        !options.previousEval &&
        lastMove !== null &&
        previousFen !== undefined &&
        !options.signal?.aborted &&
        options.reason !== 'navigate' &&
        options.reason !== 'reset';

      if (shouldBackfillPrev) {
        const prevEval = await deps.stockfish.evaluateSafe(previousFen, {
          movetimeMs: Math.min(options.movetimeMs ?? 250, 150),
          signal: options.signal,
        });
        if (prevEval) {
          options.onStockfishEval?.(previousFen, prevEval);
          const quality = analyzeMoveQuality(
            stockfish.scoreCp,
            stockfish.mate,
            prevEval,
            lastMove.color,
          );
          stockfish = { ...stockfish, ...quality };
          options.onStockfishEval?.(fen, stockfish);
        }
      }
    }
  }

  // Wait at most `explorerGraceMs` after Stockfish finishes so slow Lichess never stalls briefings (M2)
  let explorerResult: ExplorerResult;
  if (includeExplorer && deps.explorer && !status.isGameOver) {
    explorerResult = await settleExplorerWithinGrace(explorerPromise, explorerGraceMs);
    // Cancel still-pending explorer request if grace window expired
    explorerController.abort();
  } else {
    explorerResult = { moves: [], source: 'fallback', poolLabel: '' };
  }

  options.signal?.removeEventListener('abort', onOuterAbort);

  return createPositionBriefing({
    fen,
    turn,
    ply,
    lastMove,
    historySanDe,
    historySanEn,
    opening,
    stockfish,
    explorerMoves: explorerResult.moves,
    explorerPoolLabel: explorerResult.poolLabel,
    traps,
    skillLevel: options.skillLevel,
    reason: options.reason,
    boardOrientation: options.boardOrientation,
    isCheck: status.isCheck,
    isCheckmate: status.isCheckmate,
    isStalemate: status.isStalemate,
    isDraw: status.isDraw,
  });
}
