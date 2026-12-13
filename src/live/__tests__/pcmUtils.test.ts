import { describe, expect, it } from 'vitest';
import {
  base64ToInt16,
  computeRms,
  float32ToInt16Pcm,
  int16PcmToFloat32,
  int16ToBase64,
} from '../pcmUtils';

describe('pcmUtils', () => {
  it('converts Float32 samples to Int16 PCM with clamping', () => {
    const input = new Float32Array([-1.5, -1.0, -0.5, 0, 0.5, 1.0, 1.5]);
    const pcm = float32ToInt16Pcm(input);

    expect(Array.from(pcm)).toEqual([-32768, -32768, -16384, 0, 16384, 32767, 32767]);
  });

  it('round-trips Int16 PCM through Float32 accurately', () => {
    const original = new Int16Array([-32768, -12345, -1, 0, 1, 12345, 32767]);
    const float32 = int16PcmToFloat32(original);

    expect(float32[0]).toBe(-1);
    expect(float32[3]).toBe(0);
    expect(float32[6]).toBeCloseTo(1, 4);

    const restored = float32ToInt16Pcm(float32);
    for (let i = 0; i < original.length; i++) {
      expect(Math.abs(restored[i] - original[i])).toBeLessThanOrEqual(1);
    }
  });

  it('encodes and decodes Int16 little-endian PCM Base64 cleanly', () => {
    const samples = new Int16Array([-32768, -256, -1, 0, 1, 256, 16384, 32767]);
    const encoded = int16ToBase64(samples);
    const decoded = base64ToInt16(encoded);

    expect(Array.from(decoded)).toEqual(Array.from(samples));
  });

  it('handles empty and odd-byte base64 strings safely', () => {
    expect(base64ToInt16('').length).toBe(0);
    // 3 bytes -> drops trailing odd byte, keeps 1 sample (little-endian 0x0201 = 513)
    const threeBytes = btoa(String.fromCharCode(0x01, 0x02, 0xff));
    const decoded = base64ToInt16(threeBytes);
    expect(Array.from(decoded)).toEqual([0x0201]);
  });

  it('computes normalized RMS amplitude for Float32 and Int16 buffers', () => {
    expect(computeRms(new Float32Array([]))).toBe(0);
    expect(computeRms(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
    expect(computeRms(new Int16Array([16384, -16384, 16384, -16384]))).toBeCloseTo(0.5, 3);
  });
});
