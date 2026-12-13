#!/usr/bin/env node
/**
 * Stockfish-verified opening traps builder (H6 + R16).
 *
 * Reads `public/data/traps.pgn`, evaluates every candidate trap trigger move
 * AND its first refutation move with the bundled single-threaded Stockfish 19 Lite
 * WASM engine, keeping ONLY genuine tactical traps where:
 *   - The trigger move loses >= 90 cp (0.9 pawns) for the moving side, AND
 *   - The benefiting side stands >= +100 cp (+1.0 pawns) immediately afterward
 *     (or has a forced mate), AND
 *   - The first refutation move preserves >= +100 cp (+1.0 pawns) winning advantage
 *     (if the PGN's move drops the advantage, it is automatically replaced by
 *     Stockfish's best winning PV line; if no winning refutation exists, rejected).
 *
 * Maps trap titles to clean German opening names from `public/data/openings.json`
 * (never leaking English names or raw online player handles), distinguishes
 * `'potential'` vs `'triggered'` trap states, and writes `public/data/traps.json`.
 *
 * Usage:
 *   node scripts/verify-traps.mjs
 *   node scripts/verify-traps.mjs --movetime 120
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { normalizeFenToEpd, translateOpeningName } from './build-openings.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TRAPS_PGN_PATH = path.join(ROOT_DIR, 'public', 'data', 'traps.pgn');
const OPENINGS_JSON_PATH = path.join(ROOT_DIR, 'public', 'data', 'openings.json');
const STOCKFISH_JS_PATH = path.join(ROOT_DIR, 'public', 'stockfish', 'stockfish-19-lite-single.js');
const OUT_PATH = path.join(ROOT_DIR, 'public', 'data', 'traps.json');

const MIN_DROP_CP = 90;
const MIN_ADVANTAGE_AFTER_CP = 100;
const MIN_POTENTIAL_PLY = 4; // Never fire pre-trigger traps on ply 1 (1. e4) or ply 2 (1. e4 e5)
const MATE_EQUIVALENT_CP = 10000;
const UCI_MOVE_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

const RESULT_TOKEN_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;
const RESULT_NOTE_RE = /^(1-0|0-1|1\/2-1\/2)\b/;
const BAD_NAGS = new Set(['$2', '$4']); // ? and ?? (not bare ?!)

const EN_TO_DE = { N: 'S', B: 'L', R: 'T', Q: 'D', K: 'K' };
function toGermanSan(san) {
  if (!san) return '';
  const m = /^(O-O-O|O-O)([+#?!]*)$/.exec(san.trim());
  if (m) return `${m[1] === 'O-O-O' ? '0-0-0' : '0-0'}${m[2]}`;
  let out = san.trim();
  if (out[0] && EN_TO_DE[out[0]]) out = EN_TO_DE[out[0]] + out.slice(1);
  return out.replace(/=([NBRQK])/g, (_, p) => `=${EN_TO_DE[p] ?? p}`);
}

function parseHeaders(pgnText) {
  const headers = {};
  const re = /\[(\w+)\s+"([^"]*)"\]/g;
  let m;
  while ((m = re.exec(pgnText)) !== null) {
    headers[m[1]] = m[2];
  }
  return headers;
}

function parseMovetext(pgnText) {
  const lines = pgnText
    .split('\n')
    .filter((line) => !/^\s*\[.*\]\s*$/.test(line))
    .map((line) => line.replace(/;.*$/, ''));
  let text = lines.join(' ');

  const rawComments = [];
  text = text.replace(/\{([^}]*)\}/g, (_, c) => {
    rawComments.push(c.trim());
    return ` \u0000${rawComments.length - 1}\u0000 `;
  });

  let prev = '';
  while (prev !== text) {
    prev = text;
    text = text.replace(/\([^()]*\)/g, ' ');
  }

  const comments = [];
  text = text.replace(/\u0000(\d+)\u0000/g, (_, idx) => {
    comments.push(rawComments[Number(idx)]);
    return ' ';
  });

  const moves = [];
  for (let tok of text.split(/\s+/)) {
    if (!tok) continue;
    tok = tok.replace(/^\d+\.(\.\.)?/, '');
    if (!tok || RESULT_TOKEN_RE.test(tok)) continue;
    if (/^\$\d+$/.test(tok)) {
      if (BAD_NAGS.has(tok) && moves.length > 0) moves[moves.length - 1].bad = true;
      continue;
    }
    const ann = tok.match(/[?!]+$/)?.[0] ?? '';
    const san = tok.slice(0, tok.length - ann.length);
    if (!san) continue;
    const isBad = ann === '?' || ann === '??';
    moves.push({ san, bad: isBad });
  }
  return { moves, comments };
}

function pvUciToSanList(fen, pvUci, maxMoves = 6) {
  const chess = new Chess(fen);
  const sanList = [];
  for (let i = 0; i < Math.min(pvUci.length, maxMoves); i++) {
    const m = UCI_MOVE_RE.exec(pvUci[i]);
    if (!m) break;
    try {
      const moved = chess.move({ from: m[1], to: m[2], promotion: m[3] });
      if (!moved) break;
      sanList.push(moved.san);
    } catch {
      break;
    }
  }
  return sanList;
}

/** Lightweight Node wrapper around our bundled single-threaded Stockfish 19 Lite WASM. */
async function createNodeStockfish() {
  const code = await fs.readFile(STOCKFISH_JS_PATH, 'utf-8');
  const mod = { exports: {} };
  const wrapper = `(function(exports, require, module, __filename, __dirname) {\n${code}\n})`;
  vm.runInThisContext(wrapper)(mod.exports, require, mod, STOCKFISH_JS_PATH, path.dirname(STOCKFISH_JS_PATH));
  const sf = mod.exports();

  const listeners = new Set();
  sf.listener = (line) => {
    const trimmed = String(line ?? '').trim();
    if (!trimmed) return;
    for (const fn of [...listeners]) fn(trimmed);
  };

  const waitFor = (pred) =>
    new Promise((resolve) => {
      const fn = (line) => {
        if (pred(line)) {
          listeners.delete(fn);
          resolve(line);
        }
      };
      listeners.add(fn);
    });

  const uciReady = waitFor((l) => l === 'uciok');
  sf.processCommand('uci');
  await uciReady;

  const ready = waitFor((l) => l === 'readyok');
  sf.processCommand('setoption name MultiPV value 1');
  sf.processCommand('isready');
  await ready;

  const evalCache = new Map();

  /** Returns `{ whiteCp, pvUci }` from White's perspective. */
  async function evaluatePosition(fen, movetimeMs) {
    const epd = normalizeFenToEpd(fen);
    if (evalCache.has(epd)) return evalCache.get(epd);

    const chess = new Chess(fen);
    const turn = chess.turn();
    if (chess.isCheckmate()) {
      const val = { whiteCp: turn === 'w' ? -MATE_EQUIVALENT_CP : MATE_EQUIVALENT_CP, pvUci: [] };
      evalCache.set(epd, val);
      return val;
    }
    if (chess.isDraw() || chess.isStalemate()) {
      const val = { whiteCp: 0, pvUci: [] };
      evalCache.set(epd, val);
      return val;
    }

    const whiteSign = turn === 'w' ? 1 : -1;
    let lastWhiteCp = 0;
    let lastPvUci = [];

    const done = new Promise((resolve) => {
      const onLine = (line) => {
        if (line.startsWith('info ') && !line.includes(' lowerbound') && !line.includes(' upperbound')) {
          const m = /\bscore\s+(cp|mate)\s+(-?\d+)/.exec(line);
          if (m) {
            const val = Number(m[2]);
            if (m[1] === 'cp') {
              lastWhiteCp = val * whiteSign;
            } else {
              const mateWhite = val * whiteSign;
              lastWhiteCp =
                mateWhite > 0
                  ? MATE_EQUIVALENT_CP - Math.min(mateWhite, 50) * 10
                  : -MATE_EQUIVALENT_CP + Math.min(Math.abs(mateWhite), 50) * 10;
            }
          }
          const pvMatch = /\bpv\s+(.+)$/.exec(line);
          if (pvMatch) {
            const uciTokens = pvMatch[1].trim().split(/\s+/).filter((t) => UCI_MOVE_RE.test(t));
            if (uciTokens.length > 0) lastPvUci = uciTokens;
          }
        } else if (line.startsWith('bestmove ')) {
          const bestTok = line.split(/\s+/)[1];
          if (lastPvUci.length === 0 && bestTok && UCI_MOVE_RE.test(bestTok)) {
            lastPvUci = [bestTok];
          }
          listeners.delete(onLine);
          resolve({ whiteCp: lastWhiteCp, pvUci: lastPvUci });
        }
      };
      listeners.add(onLine);
    });

    sf.processCommand(`position fen ${fen}`);
    sf.processCommand(`go movetime ${movetimeMs}`);
    const result = await done;
    evalCache.set(epd, result);
    return result;
  }

  return {
    evaluatePosition,
    get cacheSize() {
      return evalCache.size;
    },
    close() {
      try {
        sf.processCommand('quit');
      } catch {
        // Ignore
      }
    },
  };
}

function lookupGermanOpeningName(fensUpToPos, openingsJson, headers) {
  for (let i = fensUpToPos.length - 1; i >= 0; i--) {
    const epd = normalizeFenToEpd(fensUpToPos[i]);
    const hit = openingsJson[epd];
    if (hit && hit[1]) {
      return hit[1];
    }
  }
  const rawOpening = headers.Opening?.trim();
  if (rawOpening) {
    return translateOpeningName(rawOpening);
  }
  return 'Eröffnungsfalle';
}

function buildGermanDescription(comments, sideToBenefit, triggerDe, refutationDe, status) {
  const winner = sideToBenefit === 'w' ? 'Weiß' : 'Schwarz';
  const refStr = refutationDe.slice(0, 4).join(' ');
  const narrative = [...comments].reverse().find((c) => c && !RESULT_NOTE_RE.test(c));
  if (narrative && !/^[A-Za-z0-9\s.,!?'-]+$/.test(narrative)) {
    return narrative;
  }
  if (status === 'triggered') {
    return refStr
      ? `Falle wurde gerade nach ${triggerDe} ausgelöst – jetzt stark für ${winner}: ${refStr}.`
      : `Falle wurde gerade nach ${triggerDe} ausgelöst (${winner} steht klar auf Gewinn).`;
  }
  return refStr
    ? `Mögliche Falle für ${winner}, falls ${triggerDe} gespielt wird – Widerlegung: ${refStr}.`
    : `Mögliche Falle für ${winner}, falls ${triggerDe} gespielt wird.`;
}

async function main() {
  const mtIdx = process.argv.indexOf('--movetime');
  const movetimeMs = mtIdx !== -1 ? Number(process.argv[mtIdx + 1]) || 120 : 120;

  const [pgnContent, openingsRaw] = await Promise.all([
    fs.readFile(TRAPS_PGN_PATH, 'utf-8'),
    fs.readFile(OPENINGS_JSON_PATH, 'utf-8'),
  ]);
  const openingsJson = JSON.parse(openingsRaw);
  const sf = await createNodeStockfish();

  const rawGames = pgnContent.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n(?=\s*\[Event )/);
  const trapMap = {};

  let gamesParsed = 0;
  let candidatesChecked = 0;
  let candidatesKept = 0;
  let candidatesRejected = 0;
  let refutationsReplaced = 0;
  let potentialSkippedEarlyPly = 0;

  const addTrap = (epd, trap) => {
    if (!trapMap[epd]) trapMap[epd] = [];
    const dup = trapMap[epd].some(
      (t) =>
        t.status === trap.status &&
        t.triggerMoveEn === trap.triggerMoveEn &&
        t.refutationMovesEn[0] === trap.refutationMovesEn[0],
    );
    if (!dup) trapMap[epd].push(trap);
  };

  for (let gIdx = 0; gIdx < rawGames.length; gIdx++) {
    const rawGame = rawGames[gIdx].trim();
    if (!rawGame) continue;

    const headers = parseHeaders(rawGame);
    const result = headers.Result ?? '';
    if (result !== '1-0' && result !== '0-1') continue;

    const { moves, comments } = parseMovetext(rawGame);
    if (moves.length < 2) continue;

    const chess = new Chess();
    const positions = [];
    const fens = [chess.fen()];

    for (let i = 0; i < moves.length; i++) {
      const fenBefore = chess.fen();
      try {
        const moved = chess.move(moves[i].san);
        if (!moved) break;
        const fenAfter = chess.fen();
        fens.push(fenAfter);
        positions.push({
          ply: i + 1,
          fenBefore,
          fenAfter,
          sanEn: moved.san,
          color: moved.color,
          bad: moves[i].bad,
        });
      } catch {
        break;
      }
    }

    if (positions.length < 2) continue;
    gamesParsed++;

    const sideToBenefit = result === '1-0' ? 'w' : 'b';
    const loserColor = sideToBenefit === 'w' ? 'b' : 'w';
    const winSign = sideToBenefit === 'w' ? 1 : -1;

    const loserEntries = positions
      .map((pos, idx) => ({ pos, idx }))
      .filter(({ pos }) => pos.color === loserColor);
    if (loserEntries.length === 0) continue;

    const candidateMap = new Map();
    for (const entry of loserEntries) {
      if (entry.pos.bad) candidateMap.set(entry.idx, entry);
    }
    for (const entry of loserEntries.slice(-2)) {
      candidateMap.set(entry.idx, entry);
    }

    for (const { pos, idx } of candidateMap.values()) {
      const refSlice = positions.slice(idx + 1, idx + 7);
      if (refSlice.length === 0) continue;

      candidatesChecked++;
      const evalBefore = await sf.evaluatePosition(pos.fenBefore, movetimeMs);
      const evalAfter = await sf.evaluatePosition(pos.fenAfter, movetimeMs);

      const evalDropCp = (evalAfter.whiteCp - evalBefore.whiteCp) * winSign;
      const winnerAdvantageAfterCp = evalAfter.whiteCp * winSign;

      if (evalDropCp < MIN_DROP_CP || winnerAdvantageAfterCp < MIN_ADVANTAGE_AFTER_CP) {
        candidatesRejected++;
        continue;
      }

      // R16: Verify the first refutation move with Stockfish!
      let refutationMovesEn = refSlice.map((p) => p.sanEn);
      const evalAfterFirstRef = await sf.evaluatePosition(refSlice[0].fenAfter, movetimeMs);
      const winnerAdvAfterRefCp = evalAfterFirstRef.whiteCp * winSign;

      if (winnerAdvAfterRefCp < MIN_ADVANTAGE_AFTER_CP) {
        const sfRefMovesEn = pvUciToSanList(pos.fenAfter, evalAfter.pvUci, 6);
        if (sfRefMovesEn.length === 0) {
          candidatesRejected++;
          continue;
        }
        // Double-check Stockfish's best refutation move preserves >= +100 cp
        const verifyBoard = new Chess(pos.fenAfter);
        const sfMoved = verifyBoard.move(sfRefMovesEn[0]);
        if (!sfMoved) {
          candidatesRejected++;
          continue;
        }
        const evalAfterSfRef = await sf.evaluatePosition(verifyBoard.fen(), movetimeMs);
        if (evalAfterSfRef.whiteCp * winSign < MIN_ADVANTAGE_AFTER_CP) {
          candidatesRejected++;
          continue;
        }
        refutationMovesEn = sfRefMovesEn;
        refutationsReplaced++;
      }

      candidatesKept++;
      const refutationMovesDe = refutationMovesEn.map(toGermanSan);
      const refutationDe = refutationMovesDe.slice(0, 4).join(' ');
      const triggerMoveEn = pos.sanEn;
      const triggerMoveDe = toGermanSan(triggerMoveEn);
      const nameDe = lookupGermanOpeningName(fens.slice(0, pos.ply + 1), openingsJson, headers);

      // 1. Pre-trigger ('potential'): only index once opening has developed (ply >= 4)
      if (pos.ply - 1 >= MIN_POTENTIAL_PLY) {
        addTrap(normalizeFenToEpd(pos.fenBefore), {
          id: `trap-${gIdx}-${pos.ply}-potential`,
          name: nameDe,
          description: buildGermanDescription(
            comments,
            sideToBenefit,
            triggerMoveDe,
            refutationMovesDe,
            'potential',
          ),
          sideToBenefit,
          matchedPly: pos.ply - 1,
          status: 'potential',
          triggerMoveEn,
          triggerMoveDe,
          refutationMovesEn,
          refutationMovesDe,
          refutationDe,
          isImmediate: false,
        });
      } else {
        potentialSkippedEarlyPly++;
      }

      // 2. Post-trigger ('triggered'): immediate refutation available right now!
      if (pos.ply >= 3) {
        addTrap(normalizeFenToEpd(pos.fenAfter), {
          id: `trap-${gIdx}-${pos.ply}-triggered`,
          name: nameDe,
          description: buildGermanDescription(
            comments,
            sideToBenefit,
            triggerMoveDe,
            refutationMovesDe,
            'triggered',
          ),
          sideToBenefit,
          matchedPly: pos.ply,
          status: 'triggered',
          triggerMoveEn,
          triggerMoveDe,
          refutationMovesEn,
          refutationMovesDe,
          refutationDe,
          isImmediate: true,
        });
      }
    }
  }

  const epdCount = Object.keys(trapMap).length;
  const json = JSON.stringify(trapMap);
  await fs.writeFile(OUT_PATH, json, 'utf-8');

  console.log(
    `Verified traps.pgn -> ${OUT_PATH}: ${gamesParsed} games, ${candidatesChecked} candidates checked (${sf.cacheSize} unique FENs @ ${movetimeMs}ms), ${candidatesKept} kept (${refutationsReplaced} weak PGN refutations replaced with Stockfish best PV), ${candidatesRejected} rejected (${potentialSkippedEarlyPly} early-ply potential skipped), ${epdCount} indexed EPDs (${(json.length / 1024).toFixed(1)} KB).`,
  );

  const check = (moves, label) => {
    const c = new Chess();
    for (const m of moves) c.move(m);
    const hits = trapMap[normalizeFenToEpd(c.fen())] ?? [];
    console.log(`Spot-check ${label}: ${hits.length} trap(s)`, hits.map((h) => `${h.status}:${h.name}(${h.triggerMoveDe})`));
  };
  check(['e4'], '1. e4');
  check(['e4', 'e5'], '1. e4 e5');
  check(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'], '1. e4 e5 2. Sf3 Sc6 3. Lc4 Lc5');

  sf.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
