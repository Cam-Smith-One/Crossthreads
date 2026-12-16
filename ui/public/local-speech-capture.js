// ISO PCM capture stays in the worklet until the user finishes or the limit is reached.
class LocalSpeechCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(Math.ceil(sampleRate * 40));
    this.length = 0;
    this.finished = false;
    this.port.onmessage = event => { if (event.data === "finish") this.finish(); };
  }
  finish() {
    if (this.finished) return;
    this.finished = true;
    const samples = this.samples.slice(0,this.length);
    this.port.postMessage(samples, [samples.buffer]);
  }
  process(inputs) {
    if (this.finished) return false;
    const mono=inputs[0]?.[0];
    if (mono) {
      const count=Math.min(mono.length,this.samples.length-this.length);
      this.samples.set(mono.subarray(0,count),this.length);
      this.length+=count;
      if (this.length === this.samples.length) this.finish();
    }
    return !this.finished;
  }
}
registerProcessor("ct-local-speech-capture", LocalSpeechCapture);
