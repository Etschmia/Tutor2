/**
 * AudioWorkletProcessor that captures mono microphone audio,
 * resamples to 16 kHz if the AudioContext runs at a different rate,
 * converts Float32 samples to 16-bit signed little-endian PCM,
 * computes RMS input level, and posts zero-copy Int16Array chunks.
 */

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SIZE_SAMPLES = 1024; // ~64 ms at 16 kHz

class PcmAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const processorOptions = (options && options.processorOptions) || {};
    this.targetSampleRate = processorOptions.targetSampleRate || TARGET_SAMPLE_RATE;
    this.chunkSize = processorOptions.chunkSize || CHUNK_SIZE_SAMPLES;
    this.muted = false;

    this.buffer = new Int16Array(this.chunkSize);
    this.bufferIndex = 0;
    this.rmsSumSq = 0;

    // Fractional phase accumulator for linear downsampling when sampleRate !== targetSampleRate
    this.resampleRatio = sampleRate / this.targetSampleRate;
    this.resamplePhase = 0;
    this.prevSample = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg && msg.type === 'setMuted') {
        this.muted = Boolean(msg.muted);
        if (this.muted) {
          this.bufferIndex = 0;
          this.rmsSumSq = 0;
          this.resamplePhase = 0;
        }
      }
    };
  }

  floatToInt16(sample) {
    const clamped = Math.max(-1, Math.min(1, sample));
    const scaled = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    return Math.max(-32768, Math.min(32767, Math.round(scaled)));
  }

  pushSample(sample) {
    this.rmsSumSq += sample * sample;
    this.buffer[this.bufferIndex++] = this.floatToInt16(sample);

    if (this.bufferIndex >= this.chunkSize) {
      const rms = Math.sqrt(this.rmsSumSq / this.chunkSize);
      const out = this.buffer;
      this.buffer = new Int16Array(this.chunkSize);
      this.bufferIndex = 0;
      this.rmsSumSq = 0;

      this.port.postMessage(
        {
          type: 'audio',
          pcm: out,
          rms: Math.min(1, rms),
        },
        [out.buffer]
      );
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    const channelData = input[0];
    if (!channelData || channelData.length === 0) {
      return true;
    }

    if (this.muted) {
      return true;
    }

    if (Math.abs(this.resampleRatio - 1) < 1e-6) {
      for (let i = 0; i < channelData.length; i++) {
        this.pushSample(channelData[i]);
      }
    } else {
      // Linear interpolation resampling from `sampleRate` to `this.targetSampleRate`
      let pos = this.resamplePhase;
      const len = channelData.length;

      while (pos < len) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = idx === 0 ? this.prevSample : channelData[idx - 1];
        const s1 = channelData[idx];
        const interpolated = s0 + (s1 - s0) * frac;
        this.pushSample(interpolated);
        pos += this.resampleRatio;
      }

      this.resamplePhase = pos - len;
      this.prevSample = channelData[len - 1];
    }

    return true;
  }
}

registerProcessor('pcm-audio-processor', PcmAudioProcessor);
