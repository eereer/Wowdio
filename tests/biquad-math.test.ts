import { describe, expect, it } from 'vitest';
import {
  computeAutoPreampDb,
  computeBiquadCoefficients,
  computeBypassMatchGainDb,
  computeCompositeResponseDb,
  computeIso226Compensation,
  evaluateBiquadMagnitudeDb,
  generateLogFrequencies,
} from '../src/dsp/biquad-math';
import type { EqFilter } from '../src/dsp/types';

describe('biquad-math & composite Auto-Preamp', () => {
  it('evaluates peaking, lowshelf, highshelf, lowpass, and highpass accurately', () => {
    const pk: EqFilter = { id: '1', enabled: true, type: 'peaking', frequency: 1000, gain: 6, q: 1.41 };
    const ls: EqFilter = { id: '2', enabled: true, type: 'lowshelf', frequency: 120, gain: 5, q: 0.7071 };
    const hs: EqFilter = { id: '3', enabled: true, type: 'highshelf', frequency: 8000, gain: -4, q: 0.7071 };
    const lp: EqFilter = { id: '4', enabled: true, type: 'lowpass', frequency: 1000, gain: 0, q: 0.7071 };
    const hp: EqFilter = { id: '5', enabled: true, type: 'highpass', frequency: 1000, gain: 0, q: 0.7071 };

    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(pk), 1000)).toBeCloseTo(6.0, 2);
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(ls), 20)).toBeCloseTo(5.0, 1);
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(hs), 20000)).toBeCloseTo(-4.0, 0);
    // Butterworth LP/HP: -3 dB at cutoff, attenuated in stopband
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(lp), 1000)).toBeCloseTo(-3.0, 1);
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(lp), 10000)).toBeLessThan(-35);
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(hp), 1000)).toBeCloseTo(-3.0, 1);
    expect(evaluateBiquadMagnitudeDb(computeBiquadCoefficients(hp), 100)).toBeLessThan(-35);
  });

  it('computes Auto-Preamp as 0 dB when all filters are cuts or disabled', () => {
    const cutsOnly: EqFilter[] = [
      { id: '1', enabled: true, type: 'peaking', frequency: 3000, gain: -4.5, q: 1.5 },
      { id: '2', enabled: false, type: 'peaking', frequency: 100, gain: 8.0, q: 1.0 },
    ];
    expect(computeAutoPreampDb(cutsOnly)).toBe(0);
    expect(computeAutoPreampDb([])).toBe(0);
  });

  it('prevents clipping across overlapping boosts and narrow high-Q peaks', () => {
    const filters: EqFilter[] = [
      { id: '1', enabled: true, type: 'peaking', frequency: 1000, gain: 4.0, q: 1.0 },
      { id: '2', enabled: true, type: 'peaking', frequency: 1000, gain: 3.0, q: 1.0 },
      { id: '3', enabled: true, type: 'peaking', frequency: 5432, gain: 9.5, q: 12.0 },
    ];
    const preamp = computeAutoPreampDb(filters, 48000, 0.1);
    expect(preamp).toBeLessThanOrEqual(-9.5);

    const freqs = generateLogFrequencies(512, 20, 20000);
    const resp = computeCompositeResponseDb(filters, freqs, 48000);
    for (let i = 0; i < resp.length; i++) {
      expect(resp[i]! + preamp).toBeLessThanOrEqual(0.02);
    }
  });

  it('computes ISO 226 compensation only below 100% volume and volume-matched bypass', () => {
    expect(computeIso226Compensation(100, 1)).toEqual({ bassBoostDb: 0, trebleBoostDb: 0 });
    expect(computeIso226Compensation(140, 1)).toEqual({ bassBoostDb: 0, trebleBoostDb: 0 });

    const quiet = computeIso226Compensation(35, 1);
    const med = computeIso226Compensation(75, 1);
    expect(quiet.bassBoostDb).toBeGreaterThan(med.bassBoostDb);
    expect(quiet.bassBoostDb).toBeGreaterThan(quiet.trebleBoostDb);

    const bassBoost: EqFilter[] = [
      { id: '1', enabled: true, type: 'lowshelf', frequency: 90, gain: 6.0, q: 0.71 },
    ];
    const preamp = computeAutoPreampDb(bassBoost);
    const matchDb = computeBypassMatchGainDb(bassBoost, preamp);
    expect(matchDb).toBeLessThan(-4.5);
    expect(matchDb).toBeGreaterThan(-7.0);
  });
});
