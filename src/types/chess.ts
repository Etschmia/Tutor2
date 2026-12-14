export type SkillLevel = 'beginner' | 'advanced';

export type PieceColor = 'w' | 'b';

export type BoardOrientation = 'white' | 'black';

export type BriefingReason =
  | 'user_move'
  | 'tutor_move'
  | 'navigate'
  | 'flip_board'
  | 'reset'
  | 'skill_change'
  | 'session_start'
  | 'reconnect'
  | 'load_session'
  | 'load_lichess_game'
  | 'restore_game';

export type LichessJudgmentName = 'Inaccuracy' | 'Mistake' | 'Blunder';

export type LichessJudgmentGlyph = '?!' | '?' | '??';

export interface LichessPlyAnalysis {
  /** 1-based half-move index (ply) this evaluation belongs to */
  ply: number;
  /** Centipawn score from White's perspective */
  evalCp?: number;
  /** Forced mate in N moves from White's perspective (+White, -Black) */
  mate?: number;
  /** Best engine move in UCI notation (when blunder/mistake/inaccuracy occurred) */
  bestUci?: string;
  /** Best engine move in English SAN */
  bestSanEn?: string;
  /** Best engine move in German SAN */
  bestSanDe?: string;
  /** Better line in English SAN */
  variationEn?: string[];
  /** Better line in German SAN */
  variationDe?: string[];
  /** Lichess mistake/blunder/inaccuracy judgment if present */
  judgment?: {
    name: LichessJudgmentName;
    glyph: LichessJudgmentGlyph;
    comment: string;
  };
}

export interface LichessPlayerInfo {
  name: string;
  rating?: number;
}

export interface LoadedLichessGame {
  /** Normalized 8-character Lichess game ID */
  id: string;
  /** Canonical game URL (https://lichess.org/<id>) */
  url: string;
  white: LichessPlayerInfo;
  black: LichessPlayerInfo;
  speed?: string;
  status?: string;
  winner?: PieceColor;
  openingNameEn?: string;
  openingEco?: string;
  /** Full mainline moves in English SAN */
  movesEn: string[];
  /** Per-ply Lichess server analysis indexed by 1-based ply */
  analysis: Record<number, LichessPlyAnalysis>;
  /** Matched color if the configured Lichess username played in this game */
  userColor?: PieceColor;
  /** Recommended initial board orientation */
  initialOrientation: BoardOrientation;
  /** Optional starting ply parsed from URL `#<ply>` hash anchor (0..movesEn.length) */
  initialPly?: number;
}

export interface SavedSession {
  id: string;
  name: string;
  /** ISO-8601 timestamp when saved */
  savedAt: string;
  /** Full game move sequence in English SAN */
  movesEn: string[];
  /** Active half-move index (0..movesEn.length) */
  currentPly: number;
  boardOrientation: BoardOrientation;
  /** Optional display label (e.g. German opening name) */
  openingLabel?: string;
  /** Optional attached Lichess game metadata & analysis */
  lichessGame?: LoadedLichessGame;
}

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
  /** Human-readable label of the Explorer rating/database pool (e.g. "Meisterpartien") */
  explorerPoolLabel?: string;
  /** Known tactical traps relevant to the current position */
  traps: TrapInfo[];
  /** Active didactic skill level */
  skillLevel: SkillLevel;
  /** Why this briefing was generated (move, navigation, reset, etc.) */
  reason?: BriefingReason;
  /** Board perspective currently shown to the player */
  boardOrientation?: BoardOrientation;
  /** Loaded Lichess game metadata when reviewing an imported game */
  lichessGame?: LoadedLichessGame;
  /** Lichess server analysis for the current ply, if available */
  currentLichessAnalysis?: LichessPlyAnalysis;
  /** True when user deviated from a loaded Lichess game into temporary side-line exploration */
  isExploringSideLine?: boolean;
  /** 0-based ply where the side-line branched off from the loaded Lichess game */
  sideLineBranchPly?: number;
  /** Best move/PV from the position BEFORE the last move (used for R4 blunder demonstration hints) */
  previousBestLine?: BestMoveLine;
  /** Game status flags */
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  /** Compact formatted briefing text sent silently to the Gemini Live session */
  summaryText: string;
}
