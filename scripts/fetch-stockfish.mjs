#!/usr/bin/env node
/**
 * Downloads the single-threaded Stockfish 19 Lite WASM build (no COOP/COEP
 * headers required) into public/stockfish/ for Web Worker execution in Vite.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'stockfish');
const VERSION = 'v19.0.2';
const BASE_URL = `https://github.com/nmrugg/stockfish.js/releases/download/${VERSION}`;
const FILES = [
  'stockfish-19-lite-single.js',
  'stockfish-19-lite-single.wasm',
];

async function downloadFile(filename) {
  const url = `${BASE_URL}/${filename}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (filename.endsWith('.wasm')) {
    const magic = buffer.subarray(0, 4).toString('hex');
    if (magic !== '0061736d') {
      throw new Error(`Invalid WASM magic header for ${filename}: ${magic}`);
    }
  }
  const outPath = path.join(OUT_DIR, filename);
  await fs.writeFile(outPath, buffer);
  console.log(`Saved ${filename} (${(buffer.length / 1024).toFixed(1)} KB) -> ${outPath}`);
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  for (const file of FILES) {
    await downloadFile(file);
  }
  console.log('Stockfish 19 lite single-threaded WASM ready.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
