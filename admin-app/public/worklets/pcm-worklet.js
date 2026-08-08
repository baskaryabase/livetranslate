// AudioWorkletProcessor that downsamples the mic's native sample rate
// (usually 44.1kHz or 48kHz) down to the 16kHz mono 16-bit PCM that Gemini
// Live Translate requires, and batches it into ~100ms chunks (Gemini's
// recommended input chunk size) before handing it back to the main thread.
//
// This uses simple nearest-neighbor decimation, which is fine for speech at
// this ratio -- if you need cleaner audio, add a low-pass filter before
// downsampling.
class PCMWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._targetRate = 16000;
    this._ratio = sampleRate / this._targetRate; // `sampleRate` is a global in AudioWorkletGlobalScope
    this._acc = 0;
    this._chunk = [];
    this._chunkSize = 1600; // 1600 samples @ 16kHz = 100ms, matching Gemini's recommended chunk size
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this._acc += 1;
        if (this._acc >= this._ratio) {
          this._acc -= this._ratio;
          const sample = Math.max(-1, Math.min(1, channel[i]));
          const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
          this._chunk.push(int16);
          if (this._chunk.length >= this._chunkSize) {
            const buf = new Int16Array(this._chunk);
            this.port.postMessage(buf.buffer, [buf.buffer]);
            this._chunk = [];
          }
        }
      }
    }
    return true; // keep processor alive
  }
}

registerProcessor("pcm-worklet-processor", PCMWorkletProcessor);
