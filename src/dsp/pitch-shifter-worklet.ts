/**
 * Zero-dependency AudioWorkletProcessor implementing a stereo dual-delay-line
 * Hann-windowed overlap-add pitch shifter (no allocations inside process()).
 *
 * Parameter:
 *  - pitchRatio: 0.5 (-12 st) to 2.0 (+12 st), default 1.0 (0 st)
 */

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor
): void;

declare const sampleRate: number;

class AutoEqPitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'pitchRatio',
        defaultValue: 1.0,
        minValue: 0.5,
        maxValue: 2.0,
        automationRate: 'k-rate',
      },
    ];
  }

  private readonly bufferSize: number;
  private readonly bufferMask: number;
  private readonly windowSamples: number;
  private readonly buffers: [Float32Array, Float32Array];
  private writeIndex = 0;
  private phase = 0;

  constructor() {
    super();
    // Power-of-two ring buffer (~85 ms at 48 kHz)
    this.bufferSize = 4096;
    this.bufferMask = this.bufferSize - 1;
    // ~42 ms Hann overlap-add grain window (balanced latency vs clarity for music/vocals)
    this.windowSamples = Math.min(2048, Math.max(1024, Math.round((sampleRate || 48000) * 0.042)));
    this.buffers = [new Float32Array(this.bufferSize), new Float32Array(this.bufferSize)];
  }

  private readLinear(buf: Float32Array, delaySamples: number): number {
    let readPos = this.writeIndex - delaySamples;
    while (readPos < 0) readPos += this.bufferSize;
    const idx0 = Math.floor(readPos) & this.bufferMask;
    const idx1 = (idx0 + 1) & this.bufferMask;
    const frac = readPos - Math.floor(readPos);
    return buf[idx0]! + frac * (buf[idx1]! - buf[idx0]!);
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || output.length === 0) {
      return true;
    }

    const ratioParam = parameters.pitchRatio;
    const ratio = ratioParam && ratioParam.length > 0 ? ratioParam[0]! : 1.0;
    const channelCount = Math.min(2, output.length);
    const frameCount = output[0]!.length;

    // Fast passthrough when pitchRatio is effectively unity
    if (Math.abs(ratio - 1.0) < 0.0005) {
      for (let ch = 0; ch < channelCount; ch++) {
        const inCh = input[ch] ?? input[0];
        const outCh = output[ch]!;
        if (inCh) {
          outCh.set(inCh);
        } else {
          outCh.fill(0);
        }
      }
      return true;
    }

    // Dual read heads offset by half a Hann window (0.5 phase) so their squared/linear weights sum to 1.0
    const phaseStep = (1.0 - ratio) / this.windowSamples;
    const twoPi = Math.PI * 2;
    const minDelay = 8;

    for (let i = 0; i < frameCount; i++) {
      // Write stereo samples into ring buffers
      for (let ch = 0; ch < channelCount; ch++) {
        const inCh = input[ch] ?? input[0];
        this.buffers[ch]![this.writeIndex] = inCh ? inCh[i]! : 0;
      }

      // Compute dual Hann-windowed delay taps
      let pA = this.phase;
      pA = pA - Math.floor(pA);
      let pB = pA + 0.5;
      if (pB >= 1.0) pB -= 1.0;

      const delayA = minDelay + pA * this.windowSamples;
      const delayB = minDelay + pB * this.windowSamples;

      // Hann windows (sum of wA + wB === 1.0 identically for phase offset 0.5)
      const wA = 0.5 * (1.0 - Math.cos(twoPi * pA));
      const wB = 0.5 * (1.0 - Math.cos(twoPi * pB));

      for (let ch = 0; ch < channelCount; ch++) {
        const buf = this.buffers[ch]!;
        const sA = this.readLinear(buf, delayA);
        const sB = this.readLinear(buf, delayB);
        output[ch]![i] = sA * wA + sB * wB;
      }

      this.writeIndex = (this.writeIndex + 1) & this.bufferMask;
      this.phase += phaseStep;
      if (this.phase >= 1.0) this.phase -= Math.floor(this.phase);
      else if (this.phase < 0.0) this.phase += Math.ceil(-this.phase);
    }

    return true;
  }
}

registerProcessor('autoeq-pitch-shifter', AutoEqPitchShifterProcessor);
