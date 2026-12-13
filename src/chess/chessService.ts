import { Chess } from 'chess.js';
import type { Move, Square } from 'chess.js';
import type { MoveRecord, PieceColor } from '../types/chess';
import type {
  BoardAnnotations,
  BoardArrow,
  DemonstrateLineRequest,
  HighlightColor,
  SquareHighlight,
  ToolExecutionResult,
  ToolName,
} from '../types/tools';
import { toEnglishSan, toGermanSan } from './sanGerman';

export const STANDARD_START_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const SQUARE_RE = /^[a-h][1-8]$/;
const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i;
const VALID_COLORS = new Set<HighlightColor>(['green', 'red', 'yellow']);
const MAX_DEMONSTRATION_MOVES = 12;
const DEFAULT_DEMO_STEP_DELAY_MS = 850;
const DEMO_RETURN_PAUSE_MS = 1200;

export type MoveInput =
  | string
  | {
      from: string;
      to: string;
      promotion?: 'q' | 'r' | 'b' | 'n';
    };

export interface GameStatus {
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  isGameOver: boolean;
}

/** Validates whether a string is a legal chess board square ("a1".."h8"). */
export function isValidSquare(value: unknown): value is string {
  return typeof value === 'string' && SQUARE_RE.test(value.trim().toLowerCase());
}

/** Normalizes a square string if valid, otherwise returns null. */
export function normalizeSquare(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return SQUARE_RE.test(normalized) ? normalized : null;
}

/** Validates a highlight/arrow semantic color. */
export function isValidHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === 'string' && VALID_COLORS.has(value as HighlightColor);
}

/**
 * Strips optional leading move numbers (e.g. "3. Sf3" -> "Sf3", "4... Lc5" -> "Lc5")
 * and trailing annotation glyphs ("!", "?", "!?") from a single move string.
 */
function sanitizeMoveToken(raw: string): string {
  return raw
    .trim()
    .replace(/^\d+\.(\.\.)?\s*/, '')
    .replace(/[!?]+$/, '')
    .trim();
}

/**
 * Attempts to execute a move (English SAN, German SAN, UCI, or {from, to, promotion})
 * on the given chess.js instance. Returns the chess.js Move object on success or null.
 */
export function tryApplyMove(chess: Chess, input: MoveInput): Move | null {
  if (typeof input !== 'string') {
    const from = normalizeSquare(input.from);
    const to = normalizeSquare(input.to);
    if (!from || !to) return null;
    try {
      return chess.move({
        from: from as Square,
        to: to as Square,
        promotion: input.promotion,
      });
    } catch {
      return null;
    }
  }

  const cleaned = sanitizeMoveToken(input);
  if (!cleaned) return null;

  // 1. Try UCI coordinate notation (e.g. "e2e4", "e7e8q", "g1f3")
  const uciMatch = UCI_RE.exec(cleaned);
  if (uciMatch) {
    try {
      const moved = chess.move({
        from: uciMatch[1].toLowerCase() as Square,
        to: uciMatch[2].toLowerCase() as Square,
        promotion: uciMatch[3] ? (uciMatch[3].toLowerCase() as 'q' | 'r' | 'b' | 'n') : undefined,
      });
      if (moved) return moved;
    } catch {
      // Fall through to SAN parsing
    }
  }

  // 2. Try direct English SAN and converted German->English SAN
  const candidates = [cleaned];
  const convertedEn = toEnglishSan(cleaned);
  if (convertedEn && convertedEn !== cleaned) {
    candidates.push(convertedEn);
  }

  for (const candidate of [...candidates]) {
    if (candidate === '0-0' || candidate === 'o-o') candidates.push('O-O');
    if (candidate === '0-0-0' || candidate === 'o-o-o') candidates.push('O-O-O');
  }

  for (const san of candidates) {
    try {
      const moved = chess.move(san);
      if (moved) return moved;
    } catch {
      // Continue trying next candidate
    }
  }

  return null;
}

function moveToRecord(move: Move, ply: number, fenAfter: string): MoveRecord {
  return {
    ply,
    moveNumber: Math.ceil(ply / 2),
    color: move.color as PieceColor,
    sanEn: move.san,
    sanDe: toGermanSan(move.san),
    uci: `${move.from}${move.to}${move.promotion ?? ''}`,
    from: move.from,
    to: move.to,
    fen: fenAfter,
  };
}

let demoCounter = 0;
function createDemoId(): string {
  demoCounter += 1;
  return `demo-${Date.now()}-${demoCounter}`;
}

/**
 * Local chess game state manager and strict validation guardrail for all
 * 5 Gemini Live board tools (`PLAN.md` Section 4B).
 */
export class ChessService {
  private chess: Chess;
  private initialFen: string;
  private history: MoveRecord[] = [];
  private currentPly = 0;
  private annotations: BoardAnnotations = { highlights: [], arrows: [] };

  constructor(initialFen = STANDARD_START_FEN) {
    this.initialFen = initialFen;
    this.chess = new Chess(initialFen);
  }

  /** Current board FEN at `currentPly`. */
  getFen(): string {
    return this.chess.fen();
  }

  /** Starting FEN of the current game. */
  getInitialFen(): string {
    return this.initialFen;
  }

  /** Side to move at `currentPly`. */
  getTurn(): PieceColor {
    return this.chess.turn() as PieceColor;
  }

  /** Active half-move index (0 = starting position). */
  getPly(): number {
    return this.currentPly;
  }

  /** Full move history (including redo moves ahead of `currentPly`). */
  getHistory(): MoveRecord[] {
    return [...this.history];
  }

  /** Moves played from starting position up to `currentPly`. */
  getActiveHistory(): MoveRecord[] {
    return this.history.slice(0, this.currentPly);
  }

  /** All FENs from starting position through `currentPly` (length = currentPly + 1). */
  getActiveFens(): string[] {
    return [this.initialFen, ...this.history.slice(0, this.currentPly).map((m) => m.fen)];
  }

  /** Most recently played move at `currentPly`, or null at start position. */
  getLastMove(): MoveRecord | null {
    return this.currentPly > 0 ? this.history[this.currentPly - 1] : null;
  }

  canUndo(): boolean {
    return this.currentPly > 0;
  }

  canRedo(): boolean {
    return this.currentPly < this.history.length;
  }

  getGameStatus(): GameStatus {
    return {
      isCheck: this.chess.isCheck(),
      isCheckmate: this.chess.isCheckmate(),
      isStalemate: this.chess.isStalemate(),
      isDraw: this.chess.isDraw(),
      isGameOver: this.chess.isGameOver(),
    };
  }

  /** Returns legal moves from the current position (optionally filtered by origin square). */
  getLegalMoves(square?: string): Move[] {
    if (square) {
      const norm = normalizeSquare(square);
      if (!norm) return [];
      return this.chess.moves({ square: norm as Square, verbose: true });
    }
    return this.chess.moves({ verbose: true });
  }

  /** Current board annotations (highlights & arrows). */
  getAnnotations(): BoardAnnotations {
    return {
      highlights: [...this.annotations.highlights],
      arrows: [...this.annotations.arrows],
    };
  }

  /**
   * Plays a legal move from the current ply.
   * Accepts English SAN, German SAN, UCI, or `{ from, to, promotion? }`.
   * If currently stepped back in history and the move matches the next recorded
   * move, simply advances `currentPly`; otherwise branches by truncating redo history.
   */
  playMove(input: MoveInput): MoveRecord | null {
    const moved = tryApplyMove(this.chess, input);
    if (!moved) return null;

    const nextPly = this.currentPly + 1;
    const fenAfter = this.chess.fen();
    const record = moveToRecord(moved, nextPly, fenAfter);

    const existingNext = this.history[this.currentPly];
    if (existingNext && existingNext.uci === record.uci && existingNext.sanEn === record.sanEn) {
      this.currentPly = nextPly;
      return existingNext;
    }

    this.history = [...this.history.slice(0, this.currentPly), record];
    this.currentPly = nextPly;
    return record;
  }

  /** Jumps to any half-move index `0..history.length` without losing redo history. */
  jumpToPly(ply: number): boolean {
    if (!Number.isInteger(ply) || ply < 0 || ply > this.history.length) {
      return false;
    }
    const targetFen = ply === 0 ? this.initialFen : this.history[ply - 1].fen;
    this.chess = new Chess(targetFen);
    this.currentPly = ply;
    return true;
  }

  /** Steps back one half-move (preserving redo history). */
  undo(): boolean {
    if (!this.canUndo()) return false;
    return this.jumpToPly(this.currentPly - 1);
  }

  /** Steps forward one half-move in redo history. */
  redo(): boolean {
    if (!this.canRedo()) return false;
    return this.jumpToPly(this.currentPly + 1);
  }

  /** Resets the game to the starting position (or a custom FEN) and clears annotations. */
  reset(fen = STANDARD_START_FEN): void {
    this.chess = new Chess(fen);
    this.initialFen = this.chess.fen();
    this.history = [];
    this.currentPly = 0;
    this.annotations = { highlights: [], arrows: [] };
  }

  /**
   * Resets the game to the standard starting position, loads an English/German SAN
   * move list into history, and positions the board at `targetPly` (default: end of list).
   */
  loadMoves(
    moves: readonly string[],
    targetPly?: number,
  ): { loadedCount: number; currentPly: number } {
    this.reset(STANDARD_START_FEN);
    for (const move of moves) {
      const played = this.playMove(move);
      if (!played) break;
    }
    const desiredPly =
      typeof targetPly === 'number' && Number.isInteger(targetPly)
        ? Math.max(0, Math.min(targetPly, this.history.length))
        : this.history.length;
    this.jumpToPly(desiredPly);
    return {
      loadedCount: this.history.length,
      currentPly: this.currentPly,
    };
  }

  /** Clears current board highlights and arrows. */
  clearAnnotations(): BoardAnnotations {
    this.annotations = { highlights: [], arrows: [] };
    return this.getAnnotations();
  }

  /** Formats up to 10 legal moves in German SAN for helpful guardrail feedback. */
  private formatLegalMoveSample(): string {
    const legal = this.chess.moves();
    if (legal.length === 0) return 'keine (Partie beendet)';
    const sample = legal.slice(0, 10).map((san) => toGermanSan(san));
    return legal.length > 10 ? `${sample.join(', ')} …` : sample.join(', ');
  }

  /**
   * Strict validation and execution guardrail for all 5 tutor board tools.
   * Implements `ToolExecutor` from `src/types/tools.ts`.
   */
  executeTool(name: ToolName, args: Record<string, unknown> = {}): ToolExecutionResult {
    switch (name) {
      case 'highlight_squares':
        return this.handleHighlightSquares(args);
      case 'draw_arrows':
        return this.handleDrawArrows(args);
      case 'demonstrate_line':
        return this.handleDemonstrateLine(args);
      case 'play_move':
        return this.handlePlayMove(args);
      case 'clear_annotations':
        return this.handleClearAnnotations();
      default: {
        const exhaustive: never = name;
        return {
          ok: false,
          tool: exhaustive,
          message: `Unbekanntes Brett-Werkzeug: "${String(name)}".`,
        };
      }
    }
  }

  private handleHighlightSquares(args: Record<string, unknown>): ToolExecutionResult {
    const rawSquares = args.squares;
    const rawColor = args.color;
    // M3: Default to replacing previous highlights (aligned with draw_arrows)
    const replace = typeof args.replace === 'boolean' ? args.replace : true;

    if (!Array.isArray(rawSquares) || rawSquares.length === 0) {
      return {
        ok: false,
        tool: 'highlight_squares',
        message: 'Ungültiger Aufruf: "squares" muss eine nicht-leere Liste von Feldern (a1–h8) sein.',
      };
    }

    const color: HighlightColor =
      rawColor === undefined
        ? 'yellow'
        : isValidHighlightColor(rawColor)
          ? rawColor
          : (null as unknown as HighlightColor);

    if (!color) {
      return {
        ok: false,
        tool: 'highlight_squares',
        message: `Ungültige Farbe "${String(rawColor)}". Erlaubt sind: green, red, yellow.`,
      };
    }

    const validHighlights: SquareHighlight[] = [];
    const seen = new Set<string>();

    for (const entry of rawSquares) {
      const sq = normalizeSquare(entry);
      if (!sq) {
        return {
          ok: false,
          tool: 'highlight_squares',
          message: `Ungültiges Feld "${String(entry)}". Erlaubte Schachfelder sind a1 bis h8.`,
        };
      }
      if (!seen.has(sq)) {
        seen.add(sq);
        validHighlights.push({ square: sq, color });
      }
    }

    const nextHighlights = replace
      ? validHighlights
      : [
          ...this.annotations.highlights.filter((h) => !seen.has(h.square)),
          ...validHighlights,
        ];

    this.annotations = {
      ...this.annotations,
      highlights: nextHighlights,
    };

    const sqList = validHighlights.map((h) => h.square).join(', ');
    return {
      ok: true,
      tool: 'highlight_squares',
      message: `Felder markiert (${color}): ${sqList}.`,
      appliedAnnotations: this.getAnnotations(),
    };
  }

  private handleDrawArrows(args: Record<string, unknown>): ToolExecutionResult {
    const rawArrows = args.arrows;
    const replace = typeof args.replace === 'boolean' ? args.replace : true;

    if (!Array.isArray(rawArrows) || rawArrows.length === 0) {
      return {
        ok: false,
        tool: 'draw_arrows',
        message: 'Ungültiger Aufruf: "arrows" muss eine nicht-leere Liste aus {from, to, color?} sein.',
      };
    }

    const parsedArrows: BoardArrow[] = [];
    for (let i = 0; i < rawArrows.length; i++) {
      const item = rawArrows[i];
      if (!item || typeof item !== 'object') {
        return {
          ok: false,
          tool: 'draw_arrows',
          message: `Ungültiger Pfeil an Position ${i + 1}: Objekt mit "from" und "to" erwartet.`,
        };
      }
      const record = item as Record<string, unknown>;
      const from = normalizeSquare(record.from);
      const to = normalizeSquare(record.to);
      if (!from || !to) {
        return {
          ok: false,
          tool: 'draw_arrows',
          message: `Ungültiger Pfeil (${String(record.from)} → ${String(record.to)}). Erlaubte Felder sind a1 bis h8.`,
        };
      }
      if (from === to) {
        return {
          ok: false,
          tool: 'draw_arrows',
          message: `Ungültiger Pfeil: Start- und Zielfeld sind identisch (${from}).`,
        };
      }

      const rawColor = record.color;
      if (rawColor !== undefined && !isValidHighlightColor(rawColor)) {
        return {
          ok: false,
          tool: 'draw_arrows',
          message: `Ungültige Pfeilfarbe "${String(rawColor)}". Erlaubt sind: green, red, yellow.`,
        };
      }
      parsedArrows.push({
        from,
        to,
        color: (rawColor as HighlightColor | undefined) ?? 'green',
      });
    }

    const nextArrows = replace
      ? parsedArrows
      : [
          ...this.annotations.arrows.filter(
            (existing) => !parsedArrows.some((a) => a.from === existing.from && a.to === existing.to),
          ),
          ...parsedArrows,
        ];

    this.annotations = {
      ...this.annotations,
      arrows: nextArrows,
    };

    const summary = parsedArrows.map((a) => `${a.from}→${a.to}`).join(', ');
    return {
      ok: true,
      tool: 'draw_arrows',
      message: `Pfeile gezeichnet: ${summary}.`,
      appliedAnnotations: this.getAnnotations(),
    };
  }

  private handleDemonstrateLine(args: Record<string, unknown>): ToolExecutionResult {
    const rawMoves = args.moves;
    if (!Array.isArray(rawMoves) || rawMoves.length === 0) {
      return {
        ok: false,
        tool: 'demonstrate_line',
        message: 'Ungültiger Aufruf: "moves" muss eine nicht-leere Zugfolge (z. B. 2–4 Züge) sein.',
      };
    }
    if (rawMoves.length > MAX_DEMONSTRATION_MOVES) {
      return {
        ok: false,
        tool: 'demonstrate_line',
        message: `Zu viele Züge für eine kurze Vorschau (${rawMoves.length}, maximal ${MAX_DEMONSTRATION_MOVES}). Bitte auf 2–4 Kernzüge begrenzen.`,
      };
    }

    // R4: Support starting the preview from an earlier ply (fromPly) or right before the last move (startBeforeLastMove)
    let startFen = this.getFen();
    if (args.fromPly !== undefined) {
      if (
        typeof args.fromPly !== 'number' ||
        !Number.isInteger(args.fromPly) ||
        args.fromPly < 0 ||
        args.fromPly > this.history.length
      ) {
        return {
          ok: false,
          tool: 'demonstrate_line',
          message: `Ungültiger Start-Halbzug fromPly=${String(args.fromPly)}. Erlaubt sind 0 bis ${this.history.length}.`,
        };
      }
      startFen = args.fromPly === 0 ? this.initialFen : this.history[args.fromPly - 1].fen;
    } else if (args.startBeforeLastMove === true) {
      if (this.currentPly === 0) {
        return {
          ok: false,
          tool: 'demonstrate_line',
          message:
            'startBeforeLastMove ist in der Grundstellung nicht möglich (es wurde noch kein Zug gespielt).',
        };
      }
      const prevPly = this.currentPly - 1;
      startFen = prevPly === 0 ? this.initialFen : this.history[prevPly - 1].fen;
    }

    const sim = new Chess(startFen);
    const movesEn: string[] = [];
    const movesDe: string[] = [];
    const fens: string[] = [];

    for (let i = 0; i < rawMoves.length; i++) {
      const raw = rawMoves[i];
      if (typeof raw !== 'string' || !raw.trim()) {
        return {
          ok: false,
          tool: 'demonstrate_line',
          message: `Ungültiger Zug bei Schritt ${i + 1}: Zug muss ein Text (SAN oder UCI) sein.`,
        };
      }

      const moved = tryApplyMove(sim, raw);
      if (!moved) {
        const legalSample = sim
          .moves()
          .slice(0, 8)
          .map((m) => toGermanSan(m))
          .join(', ');
        const sideLabel = sim.turn() === 'w' ? 'Weiß' : 'Schwarz';
        return {
          ok: false,
          tool: 'demonstrate_line',
          message: `Illegaler Zug "${raw}" bei Schritt ${i + 1} (${sideLabel} am Zug). Erlaubte Züge an dieser Stelle sind z. B.: ${legalSample || 'keine'}.`,
        };
      }

      movesEn.push(moved.san);
      movesDe.push(toGermanSan(moved.san));
      fens.push(sim.fen());
    }

    const returnToCurrent =
      typeof args.returnToCurrent === 'boolean' ? args.returnToCurrent : true;
    const stepDelayMs =
      typeof args.stepDelayMs === 'number' && args.stepDelayMs >= 200 && args.stepDelayMs <= 4000
        ? args.stepDelayMs
        : undefined;

    const effectiveStepMs = stepDelayMs ?? DEFAULT_DEMO_STEP_DELAY_MS;
    const durationMs =
      movesEn.length * effectiveStepMs + (returnToCurrent ? DEMO_RETURN_PAUSE_MS : 0);

    // R15: Clear stale real-position annotations so subsequent preview draw_arrows never resurface old highlights
    const clearedAnnotations = this.clearAnnotations();

    const demonstration: DemonstrateLineRequest = {
      id: createDemoId(),
      moves: movesEn,
      movesDe,
      fens,
      startFen,
      returnToCurrent,
      ...(stepDelayMs !== undefined ? { stepDelayMs } : {}),
    };

    return {
      ok: true,
      tool: 'demonstrate_line',
      message: `Variante wird vorgeführt (${(durationMs / 1000).toFixed(1)} s): ${movesDe.join(' ')}.`,
      demonstration,
      durationMs,
      appliedAnnotations: clearedAnnotations,
      clearAnnotations: true,
    };
  }

  private handlePlayMove(args: Record<string, unknown>): ToolExecutionResult {
    const rawMove = args.move;
    if (typeof rawMove !== 'string' || !rawMove.trim()) {
      return {
        ok: false,
        tool: 'play_move',
        message: 'Ungültiger Aufruf: "move" muss ein gültiger Schachzug (SAN oder UCI) sein.',
      };
    }

    // M8 + R14: If stepped back in history, ALLOW advancing when the move matches the exact
    // next recorded move in `history[currentPly]`; reject only when it would overwrite future moves.
    if (this.currentPly < this.history.length) {
      const probe = new Chess(this.getFen());
      const probed = tryApplyMove(probe, rawMove);
      const existingNext = this.history[this.currentPly];

      if (
        probed &&
        existingNext &&
        probed.san === existingNext.sanEn &&
        probed.from === existingNext.from &&
        probed.to === existingNext.to
      ) {
        this.jumpToPly(this.currentPly + 1);
        const cleared = this.clearAnnotations();
        return {
          ok: true,
          tool: 'play_move',
          message: `Zug ausgeführt: ${existingNext.sanDe} (${existingNext.sanEn}).`,
          playedMove: existingNext,
          appliedAnnotations: cleared,
          clearAnnotations: true,
        };
      }

      return {
        ok: false,
        tool: 'play_move',
        message:
          'Es existieren bereits weitere Züge nach dieser Stellung in der Zugliste. Nutze stattdessen demonstrate_line, um eine Variante vorzuführen, ohne den Partieverlauf zu löschen.',
      };
    }

    const played = this.playMove(rawMove);
    if (!played) {
      const sideLabel = this.getTurn() === 'w' ? 'Weiß' : 'Schwarz';
      return {
        ok: false,
        tool: 'play_move',
        message: `Illegaler Zug "${rawMove}" (${sideLabel} am Zug). Erlaubte Züge sind: ${this.formatLegalMoveSample()}.`,
      };
    }

    // M3: Clear stale arrows/highlights whenever a real move changes the board position
    const cleared = this.clearAnnotations();

    return {
      ok: true,
      tool: 'play_move',
      message: `Zug ausgeführt: ${played.sanDe} (${played.sanEn}).`,
      playedMove: played,
      appliedAnnotations: cleared,
      clearAnnotations: true,
    };
  }

  private handleClearAnnotations(): ToolExecutionResult {
    const cleared = this.clearAnnotations();
    return {
      ok: true,
      tool: 'clear_annotations',
      message: 'Alle Brett-Markierungen und Pfeile wurden entfernt.',
      appliedAnnotations: cleared,
      clearAnnotations: true,
    };
  }
}
