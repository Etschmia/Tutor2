import type { MoveRecord } from './chess';

export type HighlightColor = 'green' | 'red' | 'yellow';

export interface SquareHighlight {
  /** Algebraic square ("a1".."h8") */
  square: string;
  /** Semantic color: green = target/good, red = danger/threat, yellow = focus */
  color: HighlightColor;
}

export interface BoardArrow {
  /** Origin square ("a1".."h8") */
  from: string;
  /** Destination square ("a1".."h8") */
  to: string;
  /** Semantic color: green = plan/good, red = threat, yellow = alternative/focus */
  color: HighlightColor;
}

export interface DemonstrateLineRequest {
  /** Unique ID so repeated demonstrations reliably trigger animations */
  id: string;
  /** Validated moves in English SAN */
  moves: string[];
  /** Validated moves in German SAN for optional preview badges */
  movesDe: string[];
  /** Resulting FEN after each demonstrated move (aligned with `moves`) */
  fens: string[];
  /** Starting FEN from which the demonstration branches */
  startFen: string;
  /** Automatically return to the real board position after finishing (default true) */
  returnToCurrent: boolean;
  /** Optional animation delay per move in milliseconds */
  stepDelayMs?: number;
}

export interface BoardAnnotations {
  highlights: SquareHighlight[];
  arrows: BoardArrow[];
}

export type ToolName =
  | 'highlight_squares'
  | 'draw_arrows'
  | 'demonstrate_line'
  | 'play_move'
  | 'clear_annotations';

export interface HighlightSquaresArgs {
  squares: string[];
  color: HighlightColor;
  /** Replace previous square highlights (default true) */
  replace?: boolean;
}

export interface DrawArrowsArgs {
  arrows: Array<{
    from: string;
    to: string;
    color?: HighlightColor;
  }>;
  /** Replace previous arrows (default true) */
  replace?: boolean;
}

export interface DemonstrateLineArgs {
  moves: string[];
  returnToCurrent?: boolean;
  /** Start demonstration from the position immediately BEFORE the last played move (e.g. to show a better alternative) */
  startBeforeLastMove?: boolean;
  /** Optional explicit 0-based ply index from which to branch the demonstration */
  fromPly?: number;
}

export interface PlayMoveArgs {
  move: string;
}

export type ClearAnnotationsArgs = Record<string, never>;

export interface ToolExecutionResult {
  /** True if tool arguments passed chess.js validation and were applied */
  ok: boolean;
  /** Tool that was invoked */
  tool: ToolName;
  /** Short confirmation or guardrail correction returned silently to the model */
  message: string;
  /** Updated highlights/arrows when applicable */
  appliedAnnotations?: BoardAnnotations;
  /** Validated preview sequence to animate on the board */
  demonstration?: DemonstrateLineRequest;
  /** Estimated animation duration in ms (e.g. for `demonstrate_line`) */
  durationMs?: number;
  /** Real move played on the board by `play_move` */
  playedMove?: MoveRecord;
  /** True when `clear_annotations` cleared the board overlays */
  clearAnnotations?: boolean;
}

export type ToolExecutor = (
  name: ToolName,
  args: Record<string, unknown>,
) => Promise<ToolExecutionResult> | ToolExecutionResult;
