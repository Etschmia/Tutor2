# Tutor 2 – Konzept & Architekturplan

> **Stand:** 12. Dezember 2026  
> **Ziel:** Ein lebendiger, deutschsprachiger Schach-Eröffnungstrainer mit verzögerungsfreier Sprachein- und -ausgabe sowie synchroner visueller Führung auf dem Schachbrett.

---

## 1. Vision & Kernprinzipien

Der Vorgänger ([Schachmentor](../Schachmentor)) scheiterte im Alltag an zu hoher Latenz (sequentielle Kette aus Analyse, Wikibooks, Übersetzung und TTS), fehlender Interaktivität und unklarer visueller Zuordnung von Schachkoordinaten.

**Tutor 2** setzt komplett neu an – kleiner, lebendiger und konsequent auf das Erlebnis am Brett ausgerichtet:

1. **Verzögerungsfreier Dialog:** Der Lernende zieht Figuren am Brett und spricht einfach dabei – stellt Fragen, begründet Ideen oder unterbricht den Tutor jederzeit (*Barge-in*).
2. **Kein Koordinaten-Raten:** Alles, worüber der Tutor spricht (Felder, Drohungen, Pläne, Varianten), wird im selben Moment direkt auf dem Brett hervorgehoben oder animiert vorgeführt.
3. **Ruhige, aufgeräumte Oberfläche:** Im Fokus steht das vertraute Schachbrett mit kompakter deutscher Notation – kein mitlaufender Text-Vorlesekasten.
4. **Ein fließender Trainings-Flow statt starrer Modi:** Freies Erkunden, geführtes Repertoire-Training (einfach per Ansage wie *„Wir üben heute die Italienische Partie“*) und Fallen-/Fehler-Coaching (ehemals Lilit-Modus) gehen nahtlos ineinander über.
5. **Kein Login, kein Server-Ballast:** Reine Browser-App mit **BYOK (Bring Your Own Key)**, optimiert für Desktop / MacBook.

---

## 2. Was wir mitnehmen – und was wir bewusst weglassen

| Aus Schachmentor v1 übernehmen | Bewusst hinter uns lassen |
|---|---|
| Lichess-Farbschema (`#262421`, `#f0d9b5`, `#b58863`, `#769656`, `#d4af37`, *Atkinson Hyperlegible*) | Serielle Pipeline (Wikibooks → Übersetzung → Analyse → Text-Chunking → Einzel-TTS) |
| `react-chessboard` v5 & `chess.js` | Vorab generierte TTS-Dateien (`cache/tts`) – passen stimmlich und rhythmisch nicht in ein freies Gespräch |
| Deutsch ↔ Englisch SAN-Umwandlung (`Sf3` ↔ `Nf3`) | Starre Umschalt-Modi (*Extended / Hurry / Lilit*) |
| Bestehende Fallen-Sammlung (`traps.pgn`, 95 KB) als Start-Datensatz | Text-Vorlesepanel im Hauptfenster |
| | Eigenes Node-Backend, PostgreSQL-Datenbank & Caddy-HTTP-Auth-Login |

---

## 3. Systemarchitektur (Reine Browser-App)

Die gesamte Anwendung läuft lokal im Browser (MacBook / Desktop) und lässt sich als rein statischer Build (z. B. über Caddy ohne Login) ausliefern.

```
┌──────────────────────────────────────────────────────────────────────┐
│                         Browser (MacBook)                            │
│                                                                      │
│  ┌──────────────────────────┐      ┌──────────────────────────────┐  │
│  │  React UI (Lichess-Look) │      │  Lokale Schach-Intelligenz   │  │
│  │  • react-chessboard v5   │◄────►│  • chess.js (Regeln/FEN/PGN) │  │
│  │  • Overlays & Animation  │      │  • Stockfish WASM (Worker)   │  │
│  │  • Deutsche Zugliste     │      │  • Lichess ECO-DB (lokal)    │  │
│  │  • Sprach-Steuerung      │      │  • traps.pgn (lokal)         │  │
│  └────────────┬─────────────┘      └──────────────┬───────────────┘  │
│               │                                   │                  │
│               │ AudioWorklet (16kHz PCM In)       │ Position-Briefing│
│               │ Web Audio (24kHz PCM Out)         │ & Validierung    │
│               ▼                                   ▼                  │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │          Live-Session-Controller (WebSocket + BYOK)            │  │
│  │  • API-Key nur lokal im Browser (localStorage/sessionStorage)  │  │
│  │  • Non-blocking Tool-Dispatcher (Brett-Werkzeuge)              │  │
│  │  • Barge-in, Mikrofon-Pause, Tutor-Stumm, Session-Ende         │  │
│  └──────────────────┬─────────────────────────────┬───────────────┘  │
└─────────────────────┼─────────────────────────────┼──────────────────┘
                      │ WebSocket (direkt)          │ HTTPS fetch (optional)
                      ▼                             ▼
           Google Gemini Live API         Lichess Opening Explorer API
              (`gemini-4-live`)           (Meister & Praxis nach Elo)
```

### Technologie-Stack
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4
- **Schachbrett & Regeln:** `react-chessboard` v5, `chess.js`
- **Live-Sprachmodell:** Google Gemini Live API (`gemini-4-live`) via `@google/genai` (oder schlanker WebSocket-Client), natives Audio-In & Audio-Out
- **Engine im Browser:** `stockfish.wasm` im Web Worker (bewertet Stellungen im Hintergrund in ~200–400 ms, blockiert niemals das UI)
- **Eröffnungswissen:**
  1. **Lichess ECO-Datensatz** (`lichess-org/chess-openings`, CC0) lokal eingebettet als kompaktes JSON – ~3.500+ Eröffnungen, zugumstellungssicher über FEN/EPD, gemappt auf deutsche Namen.
  2. **Lichess Opening Explorer API** (kostenlos, CORS-fähig): Live-Abruf häufiger Praxis-Züge nach Spielstärke (z. B. 1000–1600 Elo vs. Meister).
  3. **Stockfish + `traps.pgn`:** Faktenchecker gegen KI-Halluzinationen + automatische Erkennung von taktischen Fallen und groben Fehlern.
- *Optionales Backup für später:* Sollte `gemini-4-live` deutsche Schachbegriffe (wie „Fianchetto“, „Rochade“, „Sizilianisch“) akustisch schlecht erkennen, lässt sich `gemini-transcribe-live-1` (mit Custom Vocabulary bis 1.000 Fachbegriffe) gezielt evaluieren.

---

## 4. Das Herzstück: Brett-Stimme-Choreografie

Damit das Gespräch natürlich bleibt und niemals abstrakt über bloße Koordinaten redet, laufen zwei Kanäle ständig parallel:

### A) Brett → Tutor (Stilles Kontext-Briefing)
Bei jedem Zug am Brett erzeugt die lokale Schach-Schicht blitzschnell ein kompaktes, unsichtbares Kontext-Update für die laufende `gemini-4-live`-Session:
- Gespielter Zug (Deutsch & Englisch), aktuelle FEN, erkannter Eröffnungsname
- Stockfish-Einschätzung (Bewertung, Top-2–3-Züge, Hinweis bei Patzer/Blunder)
- Häufigste Praxis-Gegenzüge (Lichess Explorer passend zum eingestellten Niveau)
- Hinweis auf akute bekannte Fallen (`traps.pgn`) oder typische taktische Stolpersteine

So muss das Sprachmodell nicht „raten“, ob ein Zug gut ist – es kann sich voll auf **didaktisches, lebendiges Erklären** konzentrieren.

### B) Tutor → Brett (Non-blocking Tool-Calling synchron zur Sprache)
Der Tutor erhält fünf klar definierte Werkzeuge, die er *während des Sprechens* aufruft:

| Tool | Wirkung auf dem Brett | Typischer Einsatz |
|---|---|---|
| `highlight_squares(squares, color)` | Markiert Felder farbig (grün = Ziel/gut, rot = Gefahr, gelb = Fokus) | *„Schau auf das Zentrum hier…“* |
| `draw_arrows(arrows)` | Zeichnet farbige Pfeile zwischen Feldern | Drohungen, Pläne, alternative Züge |
| `demonstrate_line(moves, returnToCurrent?)` | Führt 2–4 Züge animiert vor (mit erkennbarem Vorschau-Rahmen) und kehrt danach sanft zur echten Stellung zurück | *„Wenn Schwarz jetzt nimmt, passiert das hier…“* / Fallen vorführen |
| `play_move(move)` | Führt einen echten Zug auf dem Brett aus | Tutor spielt im geführten Training die Gegenseite |
| `clear_annotations()` | Entfernt alle Markierungen und Pfeile | Beim Themenwechsel oder nach Abschluss einer Erklärung |

**Schutzschicht:** Jeder Tool-Aufruf wird lokal gegen `chess.js` validiert. Illegale Züge oder ungültige Felder werden abgefangen und dem Modell still korrigiert zurückgemeldet, sodass das Brett niemals in einen kaputten Zustand gerät.

---

## 5. Trainings-Flow & Gesprächssteuerung

### Ein Modus für alles
Kein Umschalten mehr zwischen starren Programm-Modi:
- **Freies Erkunden:** Einfach ziehen, ausprobieren und Fragen stellen.
- **Geführtes Repertoire-Training:** Einfach im ersten Satz ansagen (z. B. *„Wir wollen heute die Italienische Partie mit Weiß üben“*). Der Tutor übernimmt die Gegenseite per `play_move`, reagiert auf Abweichungen und gibt Hinweise.
- **Organisches Fallen- & Fehler-Coaching:** Meldet die lokale Intelligenz eine interessante Falle in der aktuellen Stellung, bringt der Tutor sie locker ein (*„Übrigens, hier gibt’s eine gemeine Falle für Schwarz – soll ich sie dir kurz zeigen?“*) und führt sie auf Wunsch animiert vor.

### Stil & Niveau
- **Erklärstil:** Leicht, locker, ermutigend, alltagsnah – wie ein geduldiger Schachfreund am Tisch. Kurze Impulse (2–4 Sätze) statt langer Monologe.
- **Strikte visuelle Regel im System-Prompt:** Kein Feld und kein Zug wird genannt, ohne ihn gleichzeitig auf dem Brett zu markieren oder zu zeigen.
- **Niveau-Umschalter:**
  - *Einsteiger:* Grundprinzipien (Zentrum, Entwicklung, Königssicherheit), alltagssprachlich, besonders deutliches Zeigen am Brett.
  - *Fortgeschritten:* Pläne, Bauernstrukturen, konkrete Varianten, Praxis-Statistiken.

### Sprach- & Sitzungskontrolle
- **Dauerhaft offenes Gespräch** solange aktiv (mit echtem *Barge-in*).
- **Pause / Mikrofon stumm** (Button + Shortcut `Leertaste`): Für ruhige Denkpausen ohne Unterbrechung.
- **Tutor stummschalten / Stopp:** Bricht laufende Sprachausgabe sofort ab oder schaltet Audio temporär stumm.
- **Gespräch beenden:** Trennt WebSocket und Mikrofon sauber (keine weiterlaufenden API-Kosten).
- **Sicherheitsnetz:** Optionales automatisches Trennen nach einstellbarer Inaktivität (z. B. 10 Min.) plus dezente Anzeige der laufenden Sitzungszeit.

---

## 6. UI-Entwurf (Desktop / MacBook)

```
┌──────────────────────────────────────────────┬──────────────────────────┐
│  Italienische Partie · Giuoco Piano          │  [● Gespräch aktiv 04:12]│
│ ┌──────────────────────────────────────────┐ │  [Mikro Pause (Space)]   │
│ │                                          │ │  [Tutor stumm] [Beenden] │
│ │                                          │ ├──────────────────────────┤
│ │          Schachbrett (Lichess)           │ │  Niveau:                 │
│ │      mit Pfeilen, Feld-Highlights        │ │  (•) Einsteiger          │
│ │        & animierter Vorschau             │ │  ( ) Fortgeschritten     │
│ │                                          │ ├──────────────────────────┤
│ │                                          │ │  Züge (Deutsch)          │
│ └──────────────────────────────────────────┘ │   1. e4     e5           │
│ [Neustart]   [← Zurück] [Vor →]  [↻ Drehen]  │   2. Sf3    Sc6          │
│                                              │   3. Lc4    Lc5          │
│                                              │   ...                    │
│                                              ├──────────────────────────┤
│                                              │  [🔑 API-Key / Settings] │
└──────────────────────────────────────────────┴──────────────────────────┘
```

- **Kein Text-Transkript-Panel** im Hauptbereich – volle Aufmerksamkeit auf dem Brett.
- **Klickbare Zugliste:** Ein Klick auf einen früheren Zug springt dorthin zurück und informiert den Tutor entsprechend.
- **Vorschau-Indikator:** Während `demonstrate_line` eine Variante animiert, zeigt ein dezenter Rahmen/Badge (z. B. *„Vorschau – klicke oder warte für Rückkehr“*) klar an, dass gerade nur etwas demonstriert wird.

---

## 7. Umsetzungs-Roadmap (ohne Zeitdruck, Schritt für Schritt)

### Phase 0 – Fundament
- Git-Repository in `/home/librechat/tutor2` initialisieren.
- Projektgerüst mit Vite + React 19 + TypeScript + Tailwind CSS v4 aufsetzen.
- Bewährtes Lichess-Design (`index.css`), `react-chessboard` v5, `chess.js` und deutsche SAN-Notation einrichten.

### Phase 1 – Live-Voice-Durchstich (Technik-Check)
- BYOK-Dialog (API-Key lokal speichern) + direkte `gemini-4-live`-Verbindung.
- Mikrofon-Capture (`AudioWorklet`, 16 kHz PCM) + Streaming-Audio-Ausgabe (24 kHz PCM) + *Barge-in*.
- Buttons: Starten, Pause/Stumm (`Space`), Tutor stumm, Beenden + Inaktivitäts-Timeout.
- **Wichtiger Frühtest am MacBook:** Echo-Verhalten ohne Kopfhörer (Browser-AEC) prüfen, damit der Tutor sich nicht selbst unterbricht.

### Phase 2 – Brett ↔ Tutor Synchronisation
- Stilles Kontext-Update nach jedem Zug am Brett.
- Implementierung der 5 non-blocking Brett-Tools (`highlight_squares`, `draw_arrows`, `demonstrate_line`, `play_move`, `clear_annotations`) inkl. `chess.js`-Schutzschicht.
- **Feintuning:** Prüfen, welches `thinkingLevel` (`MINIMAL` / `LOW`) die schnellste und zuverlässigste parallele Tool-Ausführung liefert.

### Phase 3 – Schach-Intelligenz im Hintergrund
- Stockfish WASM im Web Worker einbinden (vorzugsweise Single-Thread-WASM, damit kein COOP/COEP-Header-Zwang entsteht – auf dem MacBook für Eröffnungen schnell genug).
- Lichess ECO-Datenbank (mit deutschen Eröffnungsnamen) lokal einbinden.
- `traps.pgn` aus Schachmentor v1 übernehmen und mit Stockfish-Fallenprüfung kombinieren.
- Lichess Opening Explorer API (Praxis-Züge nach Spielstärke) mit sauberem Fallback bei Offline/Rate-Limit anbinden.

### Phase 4 – Didaktik, Feinschliff & Praxistest
- System-Prompt für *Einsteiger* und *Fortgeschritten* feinschleifen (leicht, locker, strikte Brett-Visualisierung, natürliches Fallen-Angebot).
- Realer Praxistest am MacBook mit beiden Nutzern (insbesondere für Einsteiger-Verständlichkeit ohne Koordinaten-Kenntnis).
- Animationsgeschwindigkeiten, Pfeilfarben und Übergänge nach Gefühl nachjustieren.

### Phase 5 – Bereitstellung
- Statischer Production-Build (`dist/`).
- Einfaches Caddy-Static-Hosting ohne HTTP-Auth – Lesezeichen setzen, Key einmal eintragen, loslegen.

---

## 8. Offene Prüfpunkte für die nächste Sitzung

- **Echo-Verhalten am MacBook (Lautsprecher vs. Kopfhörer):** Gleich in Phase 1 praktisch testen, ob die eingebaute Echo-Unterdrückung des Browsers für flüssiges *Barge-in* reicht.
- **Verfügbare Stimmen in `gemini-4-live`:** 2–3 Stimmen auf Natürlichkeit im Deutschen probehören und eine sympathische Standard-Stimme wählen.
- **Deutsche Eröffnungsnamen für die ECO-Datenbank:** Entscheiden, ob wir ein kurzes Skript die ~3.500 Lichess-ECO-Einträge einmalig sauber ins Deutsche übersetzen/mappen lassen (einmaliger Build-Schritt, danach 0 ms Laufzeit).
- **Lichess Explorer API ohne Auth:** Kurz verifizieren, ob Lichess Explorer für unsere Rate weiterhin ohne Token aus dem Browser funktioniert (sonst optionales Lichess-Token oder reines Fallback auf lokale ECO + Stockfish).
