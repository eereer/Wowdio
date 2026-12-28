/**
 * Inline plain-JS fallback source for the pitch-shifter AudioWorkletProcessor,
 * used as a Blob URL fallback if runtime.getURL('pitch-shifter-worklet.js') is blocked.
 */
export const PITCH_SHIFTER_PROCESSOR_NAME = 'autoeq-pitch-shifter';

export const PITCH_SHIFTER_INLINE_SOURCE = `
class AutoEqPitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'pitchRatio', defaultValue: 1.0, minValue: 0.5, maxValue: 2.0, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.bufferSize = 4096;
    this.bufferMask = this.bufferSize - 1;
    this.windowSamples = Math.min(2048, Math.max(1024, Math.round((sampleRate || 48000) * 0.042)));
    this.buffers = [new Float32Array(this.bufferSize), new Float32Array(this.bufferSize)];
    this.writeIndex = 0;
    this.phase = 0;
  }
  readLinear(buf, delaySamples) {
    let readPos = this.writeIndex - delaySamples;
    while (readPos < 0) readPos += this.bufferSize;
    const idx0 = Math.floor(readPos) & this.bufferMask;
    const idx1 = (idx0 + 1) & this.bufferMask;
    const frac = readPos - Math.floor(readPos);
    return buf[idx0] + frac * (buf[idx1] - buf[idx0]);
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || output.length === 0) return true;
    const ratio = parameters.pitchRatio && parameters.pitchRatio.length > 0 ? parameters.pitchRatio[0] : 1.0;
    const channelCount = Math.min(2, output.length);
    const frameCount = output[0].length;
    if (Math.abs(ratio - 1.0) < 0.0005) {
      for (let ch = 0; ch < channelCount; ch++) {
        const inCh = input[ch] || input[0];
        if (inCh) output[ch].set(inCh);
        else output[ch].fill(0);
      }
      return true;
    }
    const phaseStep = (1.0 - ratio) / this.windowSamples;
    const twoPi = Math.PI * 2;
    const minDelay = 8;
    for (let i = 0; i < frameCount; i++) {
      for (let ch = 0; ch < channelCount; ch++) {
        const inCh = input[ch] || input[0];
        this.buffers[ch][this.writeIndex] = inCh ? inCh[i] : 0;
      }
      let pA = this.phase - Math.floor(this.phase);
      let pB = pA + 0.5;
      if (pB >= 1.0) pB -= 1.0;
      const delayA = minDelay + pA * this.windowSamples;
      const delayB = minDelay + pB * this.windowSamples;
      const wA = 0.5 * (1.0 - Math.cos(twoPi * pA));
      const wB = 0.5 * (1.0 - Math.cos(twoPi * pB));
      for (let ch = 0; ch < channelCount; ch++) {
        const buf = this.buffers[ch];
        output[ch][i] = this.readLinear(buf, delayA) * wA + this.readLinear(buf, delayB) * wB;
      }
      this.writeIndex = (this.writeIndex + 1) & this.bufferMask;
      this.phase += phaseStep;
      if (this.phase >= 1.0) this.phase -= Math.floor(this.phase);
      else if (this.phase < 0.0) this.phase += Math.ceil(-this.phase);
    }
    return true;
  }
}
registerProcessor('${PITCH_SHIFTER_PROCESSOR_NAME}', AutoEqPitchShifterProcessor);
`;
