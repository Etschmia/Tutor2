/**
 * Browser-safe PCM 16-bit little-endian & Base64 conversion helpers.
 * Avoids Node-only Buffer APIs so everything runs cleanly in Vite browser bundles and jsdom tests.
 */

const BASE64_CHUNK_SIZE = 0x8000;

/**
 * Converts normalized Float32 audio samples [-1.0, 1.0] to signed 16-bit PCM.
 */
export function float32ToInt16Pcm(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    const scaled = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    output[i] = Math.max(-32768, Math.min(32767, Math.round(scaled)));
  }
  return output;
}

/**
 * Converts signed 16-bit PCM samples to normalized Float32 audio samples [-1.0, 1.0].
 */
export function int16PcmToFloat32(input: Int16Array): Float32Array {
  const output = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    output[i] = input[i] / 0x8000;
  }
  return output;
}

/**
 * Encodes an Int16Array as little-endian 16-bit PCM Base64.
 */
export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(i * 2, pcm[i], true);
  }
  return uint8ToBase64(bytes);
}

/**
 * Encodes raw Uint8Array bytes to Base64 in safe chunks (prevents call-stack overflow).
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decodes Base64 little-endian 16-bit PCM into an Int16Array.
 * Safely drops any trailing odd byte if a chunk is truncated.
 */
export function base64ToInt16(base64: string): Int16Array {
  if (!base64) {
    return new Int16Array(0);
  }
  const binary = atob(base64);
  const usableBytes = binary.length - (binary.length % 2);
  const sampleCount = usableBytes / 2;
  const bytes = new Uint8Array(usableBytes);
  for (let i = 0; i < usableBytes; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = view.getInt16(i * 2, true);
  }
  return pcm;
}

/**
 * Computes normalized Root-Mean-Square (RMS) amplitude in [0, 1].
 */
export function computeRms(samples: Float32Array | Int16Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSq = 0;
  if (samples instanceof Int16Array) {
    for (let i = 0; i < samples.length; i++) {
      const n = samples[i] / 0x8000;
      sumSq += n * n;
    }
  } else {
    for (let i = 0; i < samples.length; i++) {
      const n = samples[i];
      sumSq += n * n;
    }
  }
  return Math.min(1, Math.sqrt(sumSq / samples.length));
}
