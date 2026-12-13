# Tutor 2 – Deutschsprachiger Schach-Eröffnungstrainer

> **Live-App:** **[https://tutor2.martuni.de](https://tutor2.martuni.de)** *(reine Browser-App, kein Login, BYOK)*

**Tutor 2** ist ein lebendiger, deutschsprachiger Schach-Eröffnungstrainer mit verzögerungsfreier Sprachein- und -ausgabe (Google Gemini Live API) und synchroner visueller Führung direkt auf dem Schachbrett. Statt abstrakter Koordinaten oder langer Textblöcke markiert und animiert der Tutor Felder, Drohungen, Pläne und Varianten im selben Moment, in dem er darüber spricht.

---

## Datenschutz & BYOK (Bring Your Own Key)

- **Kein Login, kein eigenes Backend, keine Datenbank:** Die Anwendung läuft vollständig als statische App im Browser.
- **Lokaler API-Key:** Dein Gemini-API-Key (und optional ein Lichess-Token) wird nach deiner Wahl ausschließlich in `localStorage` oder `sessionStorage` gespeichert und verlässt den Browser niemals außer direkt zur Google Gemini API bzw. Lichess API.
- **Sicherheitsnetz gegen laufende API-Kosten:** Einstellbarer Inaktivitäts-Timeout (Standard: 10 Minuten), automatische WebSocket-Pause nach 90 s Mikrofon-Pause mit transparenter Session Resumption und ein strikter Content-Security-Policy-Header (`connect-src` auf Gemini & Lichess begrenzt).

---

## Funktionsumfang

- **Verzögerungsfreier Sprachdialog (`gemini-4-live`):**
  - Nativer 16-kHz-PCM-Mikrofon-Stream (`AudioWorklet`, Browser-AEC/NS/AGC) und 24-kHz-PCM-Audioausgabe mit sofortigem **Barge-in** (Unterbrechen jederzeit möglich).
  - Konfigurierbares Modell (`gemini-4-live` als Standard, `gemini-3.1-flash-live-preview` oder eigenes Modell), 8 HD-Stimmen und **Thinking-Level** (`MINIMAL` / `LOW`).
  - Nahtlose **Session Resumption** über Verbindungs- und Denkpausen hinweg.
- **5 synchrone, non-blocking Brett-Werkzeuge (mit `chess.js`-Schutzschicht):**
  - `highlight_squares` (grün = Ziel/gut, rot = Gefahr, gelb = Fokus)
  - `draw_arrows` (Pläne, Drohungen, Alternativen)
  - `demonstrate_line` (animierte Vorschau von Varianten mit reservierter Statusleiste oberhalb des Bretts – verdeckt niemals Figuren)
  - `play_move` (Tutor spielt im geführten Repertoire-Training die Gegenseite, schützt zurückgeblätterte Zugverläufe)
  - `clear_annotations`
- **Lokale Schach-Intelligenz im Hintergrund:**
  - **Stockfish 19 Lite WASM** (Single-Thread Web Worker, keine COOP/COEP-Header nötig, MultiPV 3, Patzer- & Fehlererkennung, automatische Worker-Recovery).
  - **3.865 deutsche ECO-Eröffnungen** (zugumstellungssicher per EPD/FEN, lokal eingebettet).
  - **Stockfish-geprüfte Eröffnungsfallen** (`public/data/traps.json`, 412 verifizierte Stellungen mit klarer Unterscheidung zwischen *möglicher* und *ausgelöster* Falle).
  - **Lichess Opening Explorer** (Praxis-Züge nach Spielstärke mit optionalem Token sowie öffentlichem Meister-Fallback).
- **Lichess-Partien laden & analysieren:**
  - Direkt per Lichess-URL oder Spiel-ID laden (inkl. 12-stelliger Spieler-URLs).
  - Startet bei Zug 1, zeigt Lichess-Bewertungsmarker (`?!`, `?`, `??`) in der deutschen Zugliste (`Sf3`, `Lc4`, `0-0`) und richtet das Brett anhand deines optionalen **Lichess-Benutzernamens** automatisch auf deine Farbe aus.
  - **Ausprobier-Modus:** Bei alternativen Zügen in einer geladenen Lichess-Partie bleibt die Originalpartie erhalten und lässt sich jederzeit per *„Originalpartie wiederherstellen“* zurückholen.
- **Gespeicherte Sitzungen (`localStorage`):**
  - Stellungen, Zugfolgen und geladene Lichess-Partien unter eigenem Namen lokal speichern, wieder laden und mit Bestätigungsdialog löschen.
- **Ruhige Lichess-Oberfläche & Niveau-Umschaltung:**
  - Vertrautes Lichess-Dunkelschema (`#262421`, `#f0d9b5`/`#b58863`, *Atkinson Hyperlegible*), kein ablenkendes Text-Transkript, kompakte deutsche Notation, Umwandlungsauswahl (Dame/Turm/Läufer/Springer).
  - Zwei didaktische Niveaus: **Einsteiger** (Grundprinzipien, alltagsnah) und **Fortgeschritten** (Pläne, Bauernstrukturen, konkrete Varianten).
  - **Tastenkürzel:** `Leertaste` pausiert/fortsetzt das Mikrofon während eines Gesprächs; `←` / `→` blättert durch die Zugliste.

---

## Lokale Entwicklung

Voraussetzungen: Node.js ≥ 20 und npm.

```bash
# Abhängigkeiten installieren
npm install

# Entwicklungsserver starten (http://localhost:5173)
npm run dev

# TypeScript-Prüfung
npm run typecheck

# Unit- und Integrationstests (Vitest, 120 Tests)
npm test

# Statischer Produktions-Build (erzeugt dist/)
npm run build
```

Optionale Skripte zur Reproduktion der eingebetteten Schach-Daten:

```bash
node scripts/build-openings.mjs   # Erzeugt public/data/openings.json aus Lichess ECO (CC0)
node scripts/fetch-stockfish.mjs  # Lädt Stockfish 19 Lite Single-Thread WASM
node scripts/verify-traps.mjs     # Prüft public/data/traps.pgn mit Stockfish -> public/data/traps.json
```

---

## Statisches Deployment (Caddy)

Der Produktions-Build unter `dist/` enthält alle Assets (inkl. `audio-processor.js`, Stockfish WASM, Eröffnungs- und Fallen-Daten) und kann von jedem statischen Webserver ausgeliefert werden.

Eine fertige Caddy-Konfiguration mit striktem CSP-Header, `Permissions-Policy: microphone=(self)` und ohne HTTP-Auth liegt unter [`deploy/tutor2.caddy`](deploy/tutor2.caddy):

```bash
npm run build
sudo cp deploy/tutor2.caddy /etc/caddy/sites/tutor2.caddy
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## Lizenz & Drittanbieter

- **Tutor 2:** Veröffentlicht unter der **[MIT-Lizenz](LICENSE)**.
- **Stockfish 19 Lite WASM (`public/stockfish/`):** Lizenziert unter der **GNU General Public License v3.0 (GPLv3)** – siehe [`public/stockfish/LICENSE.txt`](public/stockfish/LICENSE.txt) für den vollständigen Lizenztext sowie Verweise auf den Upstream-Quellcode von Stockfish und `stockfish.js`.
- **Eröffnungsdatenbank (`public/data/openings.json`):** Basiert auf [`lichess-org/chess-openings`](https://github.com/lichess-org/chess-openings) (**CC0 1.0 Public Domain**), ins Deutsche übersetzt und als EPD-Index aufbereitet.
- **Eröffnungsfallen (`public/data/traps.pgn`, `public/data/traps.json`):** Basieren auf der öffentlichen Lichess-Studie *„700 Opening Traps – Bill Wall PART-2“* (Schachzugfolgen mit Stockfish-Verifikation aufbereitet). *Hinweis zur Lizenzklärung:* Die zugrunde liegende Lichess-Studie trägt keine explizite Open-Source-Lizenz; reine Zugfolgen sind gemeinfrei, redaktionelle PGN-Kommentare wurden nicht in `traps.json` übernommen — eine endgültige Klärung bzw. Ersetzung von `traps.pgn` durch eine rein gemeinfreie Quelle ist vorgesehen.
