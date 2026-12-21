// ISO PCM capture stays in the worklet until the user finishes or the limit is reached.
class LocalSpeechCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.samples = new Float32Array(Math.ceil(sampleRate * 40));
    this.length = 0;
    this.finished = false;
    this.endOnSilence = options?.processorOptions?.endOnSilence === true;
    this.noiseFloor = 0.0005;
    this.reportLevel = options?.processorOptions?.reportLevel === true;
    this.nextLevel = 0;
    this.voicedSamples = 0;
    this.lastVoice = 0;
    this.heardVoice = false;
    this.port.onmessage = event => { if (event.data === "finish") this.finish(); };
  }
  finish() {
    if (this.finished) return;
    this.finished = true;
    const samples = this.samples.slice(0,this.length);
    this.port.postMessage(samples, [samples.buffer]);
  }
  detectPause(frame, rms) {
    const threshold = Math.max(0.0015, this.noiseFloor * 3);
    if (rms >= threshold) {
      if (this.length - this.lastVoice > sampleRate * 0.2) this.voicedSamples = 0;
      this.lastVoice = this.length;
      this.voicedSamples += frame.length;
      if (this.voicedSamples >= sampleRate * 0.09) this.heardVoice = true;
    } else {
      // Follow quiet background changes slowly, without raising the threshold on speech.
      const blend = 1 - Math.exp(-frame.length / sampleRate);
      this.noiseFloor += (rms - this.noiseFloor) * blend;
    }
    if (this.heardVoice && this.length - this.lastVoice >= sampleRate * 1.25) this.finish();
    if (!this.heardVoice && this.length >= sampleRate * 12) {
      this.finished = true;
      this.port.postMessage("no-speech");
    }
  }
  process(inputs) {
    if (this.finished) return false;
    const mono=inputs[0]?.[0];
    if (mono) {
      const count=Math.min(mono.length,this.samples.length-this.length);
      this.samples.set(mono.subarray(0,count),this.length);
      this.length+=count;
      if ((this.endOnSilence || this.reportLevel) && count) {
        let energy = 0;
        for (const sample of mono) energy += sample * sample;
        const rms = Math.sqrt(energy / mono.length);
        if (this.reportLevel && this.length >= this.nextLevel) {
          this.port.postMessage({level:rms});
          this.nextLevel = this.length + sampleRate / 10;
        }
        if (this.endOnSilence) this.detectPause(mono,rms);
      }
      if (this.length === this.samples.length) this.finish();
    }
    return !this.finished;
  }
}
registerProcessor("ct-local-speech-capture", LocalSpeechCapture);
