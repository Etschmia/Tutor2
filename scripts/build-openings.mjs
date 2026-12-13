#!/usr/bin/env node
/**
 * Fetches the CC0 Lichess ECO chess-openings database (a.tsv - e.tsv),
 * replays each opening with chess.js to compute its transposition-safe
 * EPD/FEN key, translates the opening name into clean German chess
 * terminology, and writes a compact JSON to public/data/openings.json.
 *
 * Usage:
 *   node scripts/build-openings.mjs
 *   node scripts/build-openings.mjs --input-dir /tmp/lichess-openings
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '..', 'public', 'data', 'openings.json');
const TSV_FILES = ['a.tsv', 'b.tsv', 'c.tsv', 'd.tsv', 'e.tsv'];
const RAW_BASE = 'https://raw.githubusercontent.com/lichess-org/chess-openings/master';

/** Exact German translations for all 149 Lichess ECO opening families. */
const FAMILY_DE = {
  'Alekhine Defense': 'Aljechin-Verteidigung',
  'Amar Opening': 'Amar-Eröffnung',
  'Amazon Attack': 'Amazonen-Angriff',
  'Amsterdam Attack': 'Amsterdamer Angriff',
  "Anderssen's Opening": 'Anderssen-Eröffnung',
  'Australian Defense': 'Australische Verteidigung',
  'Barnes Defense': 'Barnes-Verteidigung',
  'Barnes Opening': 'Barnes-Eröffnung',
  'Basque Opening': 'Baskische Eröffnung',
  'Benko Gambit': 'Wolgagambit',
  'Benko Gambit Accepted': 'Angenommenes Wolgagambit',
  'Benko Gambit Declined': 'Abgelehntes Wolgagambit',
  'Benoni Defense': 'Benoni-Verteidigung',
  'Bird Opening': 'Bird-Eröffnung',
  "Bishop's Opening": 'Läuferspiel',
  'Blackmar-Diemer Gambit': 'Blackmar-Diemer-Gambit',
  'Blackmar-Diemer Gambit Accepted': 'Angenommenes Blackmar-Diemer-Gambit',
  'Blackmar-Diemer Gambit Declined': 'Abgelehntes Blackmar-Diemer-Gambit',
  'Blumenfeld Countergambit': 'Blumenfeld-Gegengambit',
  'Blumenfeld Countergambit Accepted': 'Angenommenes Blumenfeld-Gegengambit',
  'Bogo-Indian Defense': 'Bogo-Indische Verteidigung',
  'Bongcloud Attack': 'Bongcloud-Angriff',
  'Borg Defense': 'Borg-Verteidigung',
  'Canard Opening': 'Canard-Eröffnung',
  'Caro-Kann Defense': 'Caro-Kann-Verteidigung',
  'Carr Defense': 'Carr-Verteidigung',
  'Catalan Opening': 'Katalanische Eröffnung',
  'Center Game': 'Mittelgambit',
  'Center Game Accepted': 'Angenommenes Mittelgambit',
  'Clemenz Opening': 'Clemenz-Eröffnung',
  'Colle System': 'Colle-System',
  'Creepy Crawly Formation': 'Creepy-Crawly-Formation',
  'Czech Defense': 'Tschechische Verteidigung',
  'Danish Gambit': 'Nordisches Gambit',
  'Danish Gambit Accepted': 'Angenommenes Nordisches Gambit',
  'Danish Gambit Declined': 'Abgelehntes Nordisches Gambit',
  'Dresden Opening': 'Dresdner Eröffnung',
  'Duras Gambit': 'Duras-Gambit',
  'Dutch Defense': 'Holländische Verteidigung',
  'Döry Defense': 'Döry-Verteidigung',
  'East Indian Defense': 'Ostindische Verteidigung',
  'Elephant Gambit': 'Elefantengambit',
  'English Defense': 'Englische Verteidigung',
  'English Opening': 'Englische Eröffnung',
  'English Orangutan': 'Englischer Orang-Utan',
  'Englund Gambit': 'Englund-Gambit',
  'Englund Gambit Declined': 'Abgelehntes Englund-Gambit',
  'Formation': 'Formation',
  'Four Knights Game': 'Vierspringerspiel',
  'French Defense': 'Französische Verteidigung',
  'Fried Fox Defense': 'Fried-Fox-Verteidigung',
  'Global Opening': 'Globale Eröffnung',
  'Goldsmith Defense': 'Goldsmith-Verteidigung',
  'Grob Opening': 'Grobs Angriff',
  'Grünfeld Defense': 'Grünfeld-Indische Verteidigung',
  'Gunderam Defense': 'Gunderam-Verteidigung',
  'Hippopotamus Defense': 'Nilpferd-Verteidigung',
  'Horwitz Defense': 'Horwitz-Verteidigung',
  'Hungarian Opening': 'Ungarische Eröffnung',
  'Indian Defense': 'Indische Verteidigung',
  'Irish Gambit': 'Irisches Gambit',
  'Italian Game': 'Italienische Partie',
  'Kangaroo Defense': 'Känguru-Verteidigung',
  "King's Gambit": 'Königsgambit',
  "King's Gambit Accepted": 'Angenommenes Königsgambit',
  "King's Gambit Declined": 'Abgelehntes Königsgambit',
  "King's Indian Attack": 'Königsindischer Angriff',
  "King's Indian Attack, with Bf5": 'Königsindischer Angriff mit Lf5',
  "King's Indian Attack, with e6": 'Königsindischer Angriff mit e6',
  "King's Indian Defense": 'Königsindische Verteidigung',
  "King's Knight Opening": 'Königsspringer-Eröffnung',
  "King's Pawn Game": 'Königsbauernspiel',
  "King's Pawn Opening": 'Königsbauern-Eröffnung',
  'Kádas Opening': 'Kádas-Eröffnung',
  'Lasker Simul Special': 'Lasker-Simultan-Spezial',
  'Latvian Gambit': 'Lettisches Gambit',
  'Latvian Gambit Accepted': 'Angenommenes Lettisches Gambit',
  'Lemming Defense': 'Lemming-Verteidigung',
  'Lion Defense': 'Löwen-Verteidigung',
  'London System': 'Londoner System',
  'London System, with Bd3': 'Londoner System mit Ld3',
  'London System, with Be2': 'Londoner System mit Le2',
  'Marienbad System': 'Marienbader System',
  'Mexican Defense': 'Mexikanische Verteidigung',
  'Mieses Opening': 'Mieses-Eröffnung',
  'Mikenas Defense': 'Mikėnas-Verteidigung',
  'Modern Defense': 'Moderne Verteidigung',
  'Montevideo Defense': 'Montevideo-Verteidigung',
  'Neo-Grünfeld Defense': 'Neo-Grünfeld-Verteidigung',
  'Nimzo-Indian Defense': 'Nimzo-Indische Verteidigung',
  'Nimzo-Larsen Attack': 'Nimzo-Larsen-Angriff',
  'Nimzowitsch Defense': 'Nimzowitsch-Verteidigung',
  'Old Indian Defense': 'Altindische Verteidigung',
  'Owen Defense': 'Owen-Verteidigung',
  'Paleface Attack': 'Paleface-Angriff',
  "Petrov's Defense": 'Russische Verteidigung',
  'Philidor Defense': 'Philidor-Verteidigung',
  'Pirc Defense': 'Pirc-Ufimzew-Verteidigung',
  'Polish Defense': 'Polnische Verteidigung',
  'Polish Opening': 'Polnische Eröffnung',
  'Polish Opening, with d5': 'Polnische Eröffnung mit d5',
  'Ponziani Opening': 'Ponziani-Eröffnung',
  'Portuguese Opening': 'Portugiesische Eröffnung',
  "Pseudo Queen's Indian Defense": 'Pseudo-Damenindische Verteidigung',
  'Pterodactyl Defense': 'Pterodactyl-Verteidigung',
  "Queen's Gambit": 'Damengambit',
  "Queen's Gambit Accepted": 'Angenommenes Damengambit',
  "Queen's Gambit Declined": 'Abgelehntes Damengambit',
  "Queen's Indian Accelerated": 'Beschleunigte Damenindische Verteidigung',
  "Queen's Indian Defense": 'Damenindische Verteidigung',
  "Queen's Indian Defense, with e3": 'Damenindische Verteidigung mit e3',
  "Queen's Indian Defense, with e3, Bb4+ Line": 'Damenindische Verteidigung mit e3, Lb4+-Variante',
  "Queen's Pawn Game": 'Damenbauernspiel',
  "Queen's Pawn, Mengarini Attack": 'Damenbauernspiel: Mengarini-Angriff',
  'Rapport-Jobava System': 'Rapport-Jobava-System',
  'Rapport-Jobava System, with e6': 'Rapport-Jobava-System mit e6',
  'Rat Defense': 'Ratten-Verteidigung',
  'Richter-Veresov Attack': 'Richter-Weressow-Angriff',
  'Robatsch Defense': 'Robatsch-Verteidigung',
  'Rubinstein Opening': 'Rubinstein-Eröffnung',
  'Ruy Lopez': 'Spanische Partie',
  'Réti Opening': 'Réti-Eröffnung',
  'Saragossa Opening': 'Saragossa-Eröffnung',
  'Scandinavian Defense': 'Skandinavische Verteidigung',
  'Scotch Game': 'Schottische Partie',
  'Semi-Slav Defense': 'Halbslawische Verteidigung',
  'Semi-Slav Defense Accepted': 'Angenommene Halbslawische Verteidigung',
  'Sicilian Defense': 'Sizilianische Verteidigung',
  'Slav Defense': 'Slawische Verteidigung',
  'Slav Indian': 'Slawisch-Indische Verteidigung',
  'Sodium Attack': 'Natrium-Angriff',
  'St. George Defense': 'St.-Georgs-Verteidigung',
  'Tarrasch Defense': 'Tarrasch-Verteidigung',
  'Three Knights Opening': 'Dreispringerspiel',
  'Torre Attack': 'Torre-Angriff',
  'Trompowsky Attack': 'Trompowsky-Angriff',
  'Valencia Opening': 'Valencia-Eröffnung',
  'Van Geet Opening': 'Van-Geet-Eröffnung',
  "Van't Kruijs Opening": 'Van’t-Kruijs-Eröffnung',
  'Vienna Gambit, with Max Lange Defense': 'Wiener Gambit mit Max-Lange-Verteidigung',
  'Vienna Game': 'Wiener Partie',
  'Vulture Defense': 'Geier-Verteidigung',
  'Wade Defense': 'Wade-Verteidigung',
  'Ware Defense': 'Ware-Verteidigung',
  'Ware Opening': 'Ware-Eröffnung',
  'Yusupov-Rubinstein System': 'Jussupow-Rubinstein-System',
  'Zaire Defense': 'Zaire-Verteidigung',
  'Zukertort Defense': 'Zukertort-Verteidigung',
  'Zukertort Opening': 'Zukertort-Eröffnung',
};

/** Well-known full variation segment translations (exact match on comma-separated segments). */
const SEGMENT_DE = {
  'Main Line': 'Hauptvariante',
  'Classical Variation': 'Klassische Variante',
  'Classical Defense': 'Klassische Verteidigung',
  'Classical Attack': 'Klassischer Angriff',
  'Classical System': 'Klassisches System',
  'Classical': 'Klassisch',
  'Exchange Variation': 'Abtauschvariante',
  'Advance Variation': 'Vorstoßvariante',
  'Closed': 'Geschlossene Variante',
  'Closed Variation': 'Geschlossene Variante',
  'Closed Defense': 'Geschlossene Verteidigung',
  'Open': 'Offene Variante',
  'Open Variation': 'Offene Variante',
  'Open Defense': 'Offene Verteidigung',
  'Modern Variation': 'Moderne Variante',
  'Modern Defense': 'Moderne Verteidigung',
  'Modern Line': 'Moderne Variante',
  'Normal Variation': 'Normalvariante',
  'Fianchetto Variation': 'Fianchetto-Variante',
  'Fianchetto Defense': 'Fianchetto-Verteidigung',
  'Fianchetto Line': 'Fianchetto-Variante',
  'Symmetrical Variation': 'Symmetrische Variante',
  'Two Knights Defense': 'Zweispringerspiel im Nachzuge',
  'Two Knights Variation': 'Zweispringervariante',
  'Two Knights Attack': 'Zweispringerangriff',
  'Three Knights Variation': 'Dreispringervariante',
  'Four Knights Variation': 'Vierspringervariante',
  'Four Knights Game': 'Vierspringerspiel',
  'Berlin Defense': 'Berliner Verteidigung',
  'Morphy Defense': 'Morphy-Verteidigung',
  'Orthodox Defense': 'Orthodoxe Verteidigung',
  'Orthodox Variation': 'Orthodoxe Variante',
  'Dragon Variation': 'Drachenvariante',
  'Accelerated Dragon': 'Beschleunigter Drache',
  'Hyperaccelerated Dragon': 'Hyperbeschleunigter Drache',
  'Yugoslav Attack': 'Jugoslawischer Angriff',
  'Fried Liver Attack': 'Fegatello-Angriff',
  'Evans Gambit': 'Evans-Gambit',
  'Evans Gambit Accepted': 'Angenommenes Evans-Gambit',
  'Evans Gambit Declined': 'Abgelehntes Evans-Gambit',
  'Scotch Gambit': 'Schottisches Gambit',
  'Four Pawns Attack': 'Vierbauernangriff',
  'Three Pawns Attack': 'Dreibauernangriff',
  'Two Pawns Attack': 'Zweibauernangriff',
  'Bayonet Attack': 'Bajonettangriff',
  'Wing Gambit': 'Flügelgambit',
  "Bishop's Gambit": 'Läufergambit',
  "King's Knight's Gambit": 'Königsspringergambit',
  "King's English Variation": 'Königsenglische Variante',
  'Spanish Variation': 'Spanische Variante',
  'Italian Variation': 'Italienische Variante',
  'Russian Variation': 'Russische Variante',
  'Scandinavian Variation': 'Skandinavische Variante',
  'Czech Variation': 'Tschechische Variante',
  'Polish Variation': 'Polnische Variante',
  'Dutch Variation': 'Holländische Variante',
  'English Attack': 'Englischer Angriff',
  'Hungarian Defense': 'Ungarische Verteidigung',
  'Retreat Variation': 'Rückzugsvariante',
  'Positional Variation': 'Positionelle Variante',
  'Center Attack': 'Zentrumsangriff',
  'Center Fork Trick': 'Zentrumsgabel-Trick',
  'Quiet Variation': 'Ruhige Variante',
  'Aggressive Variation': 'Aggressive Variante',
  'Sharp Variation': 'Scharfe Variante',
  'Solid Variation': 'Solide Variante',
  'Delayed Exchange': 'Verzögerte Abtauschvariante',
  'Deferred': 'Aufgeschoben',
  'Accepted': 'Angenommen',
  'Declined': 'Abgelehnt',
  'Refused': 'Abgelehnt',
  'Semi-Tarrasch Defense': 'Halb-Tarrasch-Verteidigung',
  'Anglo-Slav Variation': 'Anglo-Slawische Variante',
  'Anglo-Indian Defense': 'Anglo-Indische Verteidigung',
  'Modern Steinitz Defense': 'Moderne Steinitz-Verteidigung',
  'Steinitz Defense': 'Steinitz-Verteidigung',
  'Steinitz Defense Deferred': 'Aufgeschobene Steinitz-Verteidigung',
  'Schliemann Defense': 'Jänisch-Gambit',
  'Marshall Attack': 'Marshall-Angriff',
  'Anti-Marshall': 'Anti-Marshall',
  'Chigorin Defense': 'Tschigorin-Verteidigung',
  'Chigorin Variation': 'Tschigorin-Variante',
  'Sveshnikov Variation': 'Sweschnikow-Variante',
  'Kalashnikov Variation': 'Kalaschnikow-Variante',
  'Botvinnik Variation': 'Botwinnik-Variante',
  'Botvinnik System': 'Botwinnik-System',
  'Panov Attack': 'Panow-Angriff',
  'Meran Variation': 'Meraner Variante',
  'Moscow Variation': 'Moskauer Variante',
  'Anti-Moscow Gambit': 'Anti-Moskauer Gambit',
  'Leningrad Variation': 'Leningrader Variante',
  'Stonewall Variation': 'Stonewall-Variante',
  'Stonewall Attack': 'Stonewall-Angriff',
  'Albin Countergambit': 'Albins Gegengambit',
  'Falkbeer Countergambit': 'Falkbeer-Gegengambit',
  'Smith-Morra Gambit': 'Morra-Gambit',
  'Smith-Morra Gambit Accepted': 'Angenommenes Morra-Gambit',
  'Smith-Morra Gambit Declined': 'Abgelehntes Morra-Gambit',
  'Maróczy Bind': 'Maróczy-Aufbau',
  'Hedgehog System': 'Igelstellung',
  'Fool\'s Mate': 'Narrenmatt',
  "Scholar's Mate": 'Schäfermatt',
  'Legal Trap': 'Légal-Falle',
  'Noah\'s Ark Trap': 'Arche-Noah-Falle',
  'Fishing Pole': 'Angelruten-Falle',
  'Stafford Gambit': 'Stafford-Gambit',
  'Rousseau Gambit': 'Rousseau-Gambit',
  'Traxler Counterattack': 'Traxler-Gegenangriff',
  'Lasker Defense': 'Lasker-Verteidigung',
  'Tartakower Defense': 'Tartakower-Verteidigung',
  'Cambridge Springs Defense': 'Cambridge-Springs-Verteidigung',
  'Ragozin Defense': 'Ragosin-Verteidigung',
  'Vienna Variation': 'Wiener Variante',
  'Noteboom Variation': 'Noteboom-Variante',
  'Breyer Defense': 'Breyer-Verteidigung',
  'Zaitsev System': 'Saizew-System',
  'Karpov Variation': 'Karpow-Variante',
  'Smyslov Variation': 'Smyslow-Variante',
  'Smyslov Defense': 'Smyslow-Verteidigung',
  'Petrosian Variation': 'Petrosjan-Variante',
  'Petrosian System': 'Petrosjan-System',
  'Alekhine Variation': 'Aljechin-Variante',
  'Bogoljubow Variation': 'Bogoljubow-Variante',
  'Bogoljubow Defense': 'Bogoljubow-Verteidigung',
  'Averbakh Variation': 'Awerbach-Variante',
  'London System': 'Londoner System',
  'Accelerated London System': 'Beschleunigtes Londoner System',
  'London Defense': 'Londoner Verteidigung',
  'Polish Gambit': 'Polnisches Gambit',
  'Paris Gambit': 'Pariser Gambit',
  'Berlin Variation': 'Berliner Variante',
  'Averbakh System': 'Awerbach-System',
};

/** Converts English SAN move tokens inside strings like "with Bf5" or "Bb4+ Line" to German SAN. */
function convertSanTokensInPhrase(text) {
  return text.replace(
    /\b([NBRQK])([a-h]?[1-8]?x?[a-h][1-8](?:=[NBRQ])?[+#]?)\b/g,
    (_, piece, rest) => {
      const map = { N: 'S', B: 'L', R: 'T', Q: 'D', K: 'K' };
      return (map[piece] || piece) + rest.replace(/=([NBRQ])/g, (__, p) => `=${map[p] || p}`);
    },
  );
}

/** Translates a single comma-separated variation segment into clean German. */
function translateSegment(rawSeg) {
  const seg = rawSeg.trim();
  if (!seg) return '';
  if (SEGMENT_DE[seg]) return SEGMENT_DE[seg];
  if (FAMILY_DE[seg]) return FAMILY_DE[seg];

  // Handle "with <move>" clauses cleanly
  if (/^with\s+/i.test(seg)) {
    return convertSanTokensInPhrase(seg.replace(/^with\s+/i, 'mit '));
  }

  let out = seg;

  // Handle trailing Accepted / Declined / Deferred
  let suffix = '';
  if (/\s+Accepted$/i.test(out)) {
    out = out.replace(/\s+Accepted$/i, '');
    suffix = ' (angenommen)';
  } else if (/\s+Declined$/i.test(out)) {
    out = out.replace(/\s+Declined$/i, '');
    suffix = ' (abgelehnt)';
  } else if (/\s+Deferred$/i.test(out)) {
    out = out.replace(/\s+Deferred$/i, '');
    suffix = ' (aufgeschoben)';
  }

  if (SEGMENT_DE[out]) {
    return SEGMENT_DE[out] + suffix;
  }

  // Compound suffix patterns: "<Name> Variation" -> "<Name>-Variante"
  const compoundRules = [
    [/^(.+?)\s+Countergambit$/i, '$1-Gegengambit'],
    [/^(.+?)\s+Counterattack$/i, '$1-Gegenangriff'],
    [/^(.+?)\s+Variation$/i, '$1-Variante'],
    [/^(.+?)\s+Defense$/i, '$1-Verteidigung'],
    [/^(.+?)\s+Attack$/i, '$1-Angriff'],
    [/^(.+?)\s+Gambit$/i, '$1-Gambit'],
    [/^(.+?)\s+System$/i, '$1-System'],
    [/^(.+?)\s+Opening$/i, '$1-Eröffnung'],
    [/^(.+?)\s+Line$/i, '$1-Variante'],
    [/^(.+?)\s+Trap$/i, '$1-Falle'],
    [/^(.+?)\s+Formation$/i, '$1-Formation'],
    [/^(.+?)\s+Setup$/i, '$1-Aufbau'],
  ];

  for (const [regex, replacement] of compoundRules) {
    if (regex.test(out)) {
      out = out.replace(regex, replacement);
      // Avoid double hyphens like "Anti-Moscow-Variante" staying tidy, and fix "Modern-Variante" -> "Moderne Variante"
      out = out
        .replace(/^Modern-Variante$/i, 'Moderne Variante')
        .replace(/^Classical-Variante$/i, 'Klassische Variante')
        .replace(/^Closed-Variante$/i, 'Geschlossene Variante')
        .replace(/^Open-Variante$/i, 'Offene Variante')
        .replace(/^Symmetrical-Variante$/i, 'Symmetrische Variante')
        .replace(/^Accelerated-Variante$/i, 'Beschleunigte Variante')
        .replace(/^Delayed-Variante$/i, 'Verzögerte Variante')
        .replace(/^Exchange-Variante$/i, 'Abtauschvariante')
        .replace(/^Advance-Variante$/i, 'Vorstoßvariante');
      break;
    }
  }

  // Common inline phrases
  out = out
    .replace(/\bwith\s+/gi, 'mit ')
    .replace(/\bMain Line\b/g, 'Hauptvariante')
    .replace(/\bKing's\b/g, 'Königs-')
    .replace(/\bQueen's\b/g, 'Damen-')
    .replace(/\bKnight's\b/g, 'Springer-')
    .replace(/\bBishop's\b/g, 'Läufer-');

  return convertSanTokensInPhrase(out) + suffix;
}

/** Translates a full Lichess ECO opening name ("Family: Var1, Var2") into clean German. */
export function translateOpeningName(nameEn) {
  const colonIdx = nameEn.indexOf(':');
  if (colonIdx === -1) {
    return FAMILY_DE[nameEn] || translateSegment(nameEn);
  }
  const familyEn = nameEn.slice(0, colonIdx).trim();
  const restEn = nameEn.slice(colonIdx + 1).trim();

  const familyDe = FAMILY_DE[familyEn] || translateSegment(familyEn);
  const segmentsDe = restEn
    .split(',')
    .map((s) => translateSegment(s))
    .filter(Boolean);

  if (segmentsDe.length === 0) return familyDe;
  return `${familyDe}: ${segmentsDe.join(', ')}`;
}

/** Normalizes a FEN to 4-field transposition-safe EPD (placement, turn, castling, ep). */
export function normalizeFenToEpd(fen) {
  return fen.split(/\s+/).slice(0, 4).join(' ');
}

/** Replays a Lichess TSV PGN string and returns its normalized EPD key. */
function pgnToEpd(pgn) {
  const chess = new Chess();
  const tokens = pgn
    .replace(/\{[^}]*\}/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.(\.\.)?/, '').trim())
    .filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));

  for (const san of tokens) {
    const move = chess.move(san);
    if (!move) {
      throw new Error(`Illegal move "${san}" in PGN: ${pgn}`);
    }
  }
  return normalizeFenToEpd(chess.fen());
}

async function loadTsvText(filename, inputDir) {
  if (inputDir) {
    return fs.readFile(path.join(inputDir, filename), 'utf-8');
  }
  const url = `${RAW_BASE}/${filename}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return res.text();
}

async function main() {
  const inputDirIdx = process.argv.indexOf('--input-dir');
  const inputDir = inputDirIdx !== -1 ? process.argv[inputDirIdx + 1] : null;

  const openings = {};
  let totalRows = 0;
  let skipped = 0;
  let unmappedFamilies = new Set();

  for (const file of TSV_FILES) {
    const text = await loadTsvText(file, inputDir);
    const lines = text.split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const [eco, nameEn, pgn] = line.split('\t');
      if (!eco || !nameEn || !pgn) continue;
      totalRows++;

      const fam = nameEn.split(':')[0].trim();
      if (!FAMILY_DE[fam]) unmappedFamilies.add(fam);

      try {
        const epd = pgnToEpd(pgn);
        const nameDe = translateOpeningName(nameEn);
        // Keep the first (usually canonical) entry if exact EPD repeats
        if (!openings[epd]) {
          openings[epd] = [eco, nameDe, nameEn];
        }
      } catch (err) {
        skipped++;
        console.warn(`Skipping ${eco} ${nameEn}: ${err.message}`);
      }
    }
  }

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });
  const json = JSON.stringify(openings);
  await fs.writeFile(OUT_PATH, json, 'utf-8');

  const count = Object.keys(openings).length;
  console.log(
    `Built ${OUT_PATH}: ${count} unique EPD positions from ${totalRows} rows (${skipped} skipped), ${(json.length / 1024).toFixed(1)} KB.`,
  );
  if (unmappedFamilies.size > 0) {
    console.warn('Unmapped families:', [...unmappedFamilies]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
