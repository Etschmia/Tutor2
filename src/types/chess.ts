export type SkillLevel = 'beginner' | 'advanced';

export type PieceColor = 'w' | 'b';

export type BoardOrientation = 'white' | 'black';

export type BriefingReason =
  | 'user_move'
  | 'tutor_move'
  | 'navigate'
  | 'reset'
  | 'skill_change'
  | 'session_start'
  | 'reconnect';

export interface MoveRecord {
  /** 1-based half-move index (1 = White's 1st move, 2 = Black's 1st move, ...) */
  ply: number;
  /** 1-based full-move number (Math.ceil(ply / 2)) */
  moveNumber: number;
  /** Side that played the move */
  color: PieceColor;
  /** Standard English algebraic notation (e.g. "Nf3", "Bc4", "O-O") */
  sanEn: string;
  /** German algebraic notation (e.g. "Sf3", "Lc4", "0-0") */
  sanDe: string;
  /** Coordinate UCI notation (e.g. "g1f3", "e7e8q") */
  uci: string;
  /** Origin square ("a1".."h8") */
  from: string;
  /** Destination square ("a1".."h8") */
  to: string;
  /** Resulting FEN immediately after this move */
  fen: string;
}

export interface OpeningInfo {
  /** ECO classification code (e.g. "C50") */
  eco: string;
  /** German opening name (e.g. "Italienische Partie: Giuoco Piano") */
  nameDe: string;
  /** English opening name from Lichess ECO DB */
  nameEn: string;
  /** Normalized EPD key matched in local openings database */
  epd?: string;
  /** Canonical PGN move sequence of the opening, if available */
  pgn?: string;
}

export interface BestMoveLine {
  /** Move in UCI notation (e.g. "e2e4") */
  uci: string;
  /** Move in English SAN */
  sanEn: string;
  /** Move in German SAN */
  sanDe: string;
  /** Evaluation in centipawns from White's perspective (null if forced mate) */
  scoreCp: number | null;
  /** Forced mate in N moves from White's perspective (+White mates, -Black mates) */
  mate: number | null;
  /** Principal variation moves in UCI */
  pvUci?: string[];
  /** Principal variation moves in German SAN */
  pvSanDe?: string[];
}

export interface StockfishEval {
  /** Evaluated FEN */
  fen: string;
  /** Search depth reached */
  depth: number;
  /** Best evaluation in centipawns from White's perspective (null if forced mate) */
  scoreCp: number | null;
  /** Forced mate in N moves from White's perspective (+White mates, -Black mates) */
  mate: number | null;
  /** Top 2–3 MultiPV candidate lines */
  bestMoves: BestMoveLine[];
  /** True when the last played move caused a significant evaluation drop */
  isBlunder: boolean;
  /** Optional moderate inaccuracy/mistake flag */
  isMistake?: boolean;
  /** Positive centipawn loss of the last move relative to previous position */
  evalDropCp?: number;
  /** Short German explanation if a blunder or mistake occurred */
  blunderHint?: string;
}

export interface ExplorerMove {
  /** Move in UCI notation */
  uci: string;
  /** Move in English SAN */
  sanEn: string;
  /** Move in German SAN */
  sanDe: string;
  /** Number of White wins */
  white: number;
  /** Number of draws */
  draws: number;
  /** Number of Black wins */
  black: number;
  /** Total games played with this move */
  totalGames: number;
  /** Share of games in this position (0..1) */
  playRate: number;
  /** Optional average player rating */
  averageRating?: number;
}

export interface TrapInfo {
  /** Stable identifier for the trap entry */
  id: string;
  /** Human-readable trap title (German opening name) */
  name: string;
  /** Optional explanation or PGN comment */
  description?: string;
  /** Side that profits from the trap */
  sideToBenefit: PieceColor;
  /** Number of half-moves matched so far */
  matchedPly: number;
  /** Whether the trap can still be walked into ('potential') or was just sprung ('triggered') */
  status: 'potential' | 'triggered';
  /** Tempting/blunder move that springs the trap, in English SAN */
  triggerMoveEn?: string;
  /** Tempting/blunder move in German SAN */
  triggerMoveDe?: string;
  /** Key follow-up/refutation moves in English SAN */
  refutationMovesEn: string[];
  /** Key follow-up/refutation moves in German SAN */
  refutationMovesDe: string[];
  /** Formatted German refutation line summary */
  refutationDe?: string;
  /** @deprecated Prefer `status === 'triggered'`; kept optional for compatibility */
  isImmediate?: boolean;
}

export interface PositionBriefing {
  /** Current board FEN */
  fen: string;
  /** Side to move */
  turn: PieceColor;
  /** Current half-move count */
  ply: number;
  /** Most recently played move, or null at starting position */
  lastMove: MoveRecord | null;
  /** Played moves up to current ply in German SAN */
  historySanDe: string[];
  /** Played moves up to current ply in English SAN */
  historySanEn: string[];
  /** Recognized chess opening, if any */
  opening: OpeningInfo | null;
  /** Latest Stockfish evaluation, or null while pending/unavailable */
  stockfish: StockfishEval | null;
  /** Most common practical replies from Lichess Opening Explorer */
  explorerMoves: ExplorerMove[];
  /** Known tactical traps relevant to the current position */
  traps: TrapInfo[];
  /** Active didactic skill level */
  skillLevel: SkillLevel;
  /** Why this briefing was generated (move, navigation, reset, etc.) */
  reason?: BriefingReason;
  /** Board perspective currently shown to the player */
  boardOrientation?: BoardOrientation;
  /** Game status flags */
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  /** Compact formatted briefing text sent silently to the Gemini Live session */
  summaryText: string;
}
