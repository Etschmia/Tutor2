import type {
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
import type { LichessExplorerClient } from './lichessExplorer';
import type { OpeningsDatabase } from './openingsDb';
import { formatMoveList } from './sanGerman';
import type { StockfishClient } from './stockfishClient';
import type { TrapsIndex } from './trapsDb';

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

/**
 * Formats a compact, structured silent Board->Tutor briefing text (`PLAN.md` Section 4A)
 * so Gemini Live knows the exact move, opening, engine truth, practical replies, and traps
 * without hallucinating tactics or coordinates.
 */
export function formatBriefingSummary(input: PositionBriefingInput): string {
  const lines: string[] = [];
  const turnLabel = input.turn === 'w' ? 'Weiß' : 'Schwarz';
  const levelLabel = input.skillLevel === 'beginner' ? 'Einsteiger' : 'Fortgeschritten';

  lines.push(`[BRETT-UPDATE | Halbzug ${input.ply} | Am Zug: ${turnLabel} | Niveau: ${levelLabel}]`);

  if (input.lastMove) {
    const mover = input.lastMove.color === 'w' ? 'Weiß' : 'Schwarz';
    lines.push(
      `Letzter Zug: ${mover} spielte ${input.lastMove.sanDe} (EN: ${input.lastMove.sanEn}, ${input.lastMove.from}→${input.lastMove.to})`,
    );
  } else {
    lines.push('Stellung: Grundstellung (Partiebeginn)');
  }

  if (input.historySanDe.length > 0) {
    lines.push(`Zugfolge (DE): ${formatMoveList(input.historySanDe)}`);
  }

  lines.push(`FEN: ${input.fen}`);

  // Game status alerts
  const statusFlags: string[] = [];
  if (input.isCheckmate) statusFlags.push('SCHACHMATT');
  else if (input.isCheck) statusFlags.push('SCHACH');
  if (input.isStalemate) statusFlags.push('PATT');
  else if (input.isDraw) statusFlags.push('REMIS');
  if (statusFlags.length > 0) {
    lines.push(`Status: ${statusFlags.join(', ')}`);
  }

  // Opening name
  if (input.opening) {
    const enNote =
      input.opening.nameEn && input.opening.nameEn !== input.opening.nameDe
        ? ` / ${input.opening.nameEn}`
        : '';
    lines.push(`Eröffnung: ${input.opening.nameDe} [${input.opening.eco}]${enNote}`);
  }

  // Stockfish engine assessment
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

  // Practical moves from Lichess Explorer
  if (input.explorerMoves.length > 0) {
    const pool = input.explorerPoolLabel ? ` (${input.explorerPoolLabel})` : '';
    const moveSummary = input.explorerMoves
      .slice(0, 4)
      .map((m) => `${m.sanDe} ${Math.round(m.playRate * 100)}%`)
      .join(', ');
    lines.push(`Praxis-Züge${pool}: ${moveSummary}`);
  }

  // Active opening traps
  if (input.traps.length > 0) {
    for (const trap of input.traps.slice(0, 2)) {
      const winner = trap.sideToBenefit === 'w' ? 'Weiß' : 'Schwarz';
      const triggerPart = trap.triggerMoveDe
        ? ` Auslöser: ${trap.triggerMoveDe} (${trap.triggerMoveEn ?? ''}).`
        : '';
      const refPart =
        trap.refutationMovesDe.length > 0
          ? ` Widerlegung: ${trap.refutationMovesDe.slice(0, 4).join(' ')}.`
          : '';
      lines.push(`FALLE AKTIV (${winner} profitiert): ${trap.name}.${triggerPart}${refPart}`);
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
    isCheck: input.isCheck,
    isCheckmate: input.isCheckmate,
    isStalemate: input.isStalemate,
    isDraw: input.isDraw,
    summaryText: formatBriefingSummary(input),
  };
}

/**
 * Assembles a complete `PositionBriefing` for the current board state in `ChessService`,
 * running Stockfish WASM and Lichess Explorer concurrently without blocking the UI.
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
  const historySanDe = activeHistory.map((m) => m.sanDe);
  const historySanEn = activeHistory.map((m) => m.sanEn);
  const status = deps.chess.getGameStatus();

  const opening = deps.openings ? deps.openings.lookupHistory(deps.chess.getActiveFens()) : null;
  const traps = deps.traps ? deps.traps.findTraps(fen) : [];

  const includeStockfish = options.includeStockfish ?? true;
  const includeExplorer = options.includeExplorer ?? true;

  const [stockfish, explorerResult] = await Promise.all([
    includeStockfish && deps.stockfish
      ? deps.stockfish.evaluateSafe(fen, {
          movetimeMs: options.movetimeMs,
          previousEval: options.previousEval,
          lastMoveColor: lastMove?.color,
          signal: options.signal,
        })
      : Promise.resolve(null),
    includeExplorer && deps.explorer && !status.isGameOver
      ? deps.explorer.getMoves(fen, {
          skillLevel: options.skillLevel,
          ratingPreset: options.ratingPreset,
          lichessToken: options.lichessToken,
          signal: options.signal,
        })
      : Promise.resolve({ moves: [], source: 'fallback' as const, poolLabel: '' }),
  ]);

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
    isCheck: status.isCheck,
    isCheckmate: status.isCheckmate,
    isStalemate: status.isStalemate,
    isDraw: status.isDraw,
  });
}
