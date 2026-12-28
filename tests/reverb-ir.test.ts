import { describe, expect, it } from 'vitest';
import { generateReverbIrBuffers } from '../src/dsp/reverb-ir';
import type { ReverbSpace } from '../src/dsp/types';

function rmsSlice(buf: Float32Array, start: number, end: number): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    const v = buf[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

describe('procedural stereo reverb IR generator (reverb-ir.ts)', () => {
  const spaces: ReverbSpace[] = ['room', 'hall', 'cathedral', 'plate', 'dreamy'];

  it('generates finite, non-NaN, bounded stereo buffers for all 5 spaces', () => {
    for (const space of spaces) {
      const ir = generateReverbIrBuffers(48000, space, 1.5);
      expect(ir.length).toBe(72000);
      expect(ir.left.length).toBe(ir.length);
      expect(ir.right.length).toBe(ir.length);

      let diffSum = 0;
      let nonFiniteCount = 0;
      let outOfBoundsCount = 0;
      for (let i = 0; i < ir.length; i++) {
        const l = ir.left[i]!;
        const r = ir.right[i]!;
        if (!Number.isFinite(l) || !Number.isFinite(r)) nonFiniteCount++;
        if (Math.abs(l) > 1 || Math.abs(r) > 1) outOfBoundsCount++;
        diffSum += Math.abs(l - r);
      }

      expect(nonFiniteCount).toBe(0);
      expect(outOfBoundsCount).toBe(0);
      // Stereo decorrelation: left and right channels must not be identical
      expect(diffSum).toBeGreaterThan(10);
    }
  });

  it('decays smoothly over the configured decaySec duration', () => {
    const ir = generateReverbIrBuffers(48000, 'hall', 2.0);
    const earlyRms = rmsSlice(ir.left, 2000, 14000);
    const midRms = rmsSlice(ir.left, 40000, 52000);
    const tailRms = rmsSlice(ir.left, ir.length - 6000, ir.length);

    expect(earlyRms).toBeGreaterThan(midRms * 3);
    expect(midRms).toBeGreaterThan(tailRms * 3);
    // Final samples fade cleanly to near zero
    expect(Math.abs(ir.left[ir.length - 1]!)).toBeLessThan(0.005);
  });

  it('clamps extreme decaySec inputs safely (0.4s - 6.0s)', () => {
    const shortIr = generateReverbIrBuffers(48000, 'room', 0.05);
    const longIr = generateReverbIrBuffers(48000, 'cathedral', 99);
    expect(shortIr.length).toBe(Math.round(48000 * 0.4));
    expect(longIr.length).toBe(Math.round(48000 * 6.0));
  });
});
