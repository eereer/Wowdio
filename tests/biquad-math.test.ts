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

describe('biquad-math & Auto-Preamp', () => {
  it('evaluates a peaking filter accurately at its center frequency', () => {
    const filter: EqFilter = {
      id: 'f1',
      enabled: true,
      type: 'peaking',
      frequency: 1000,
      gain: 6.0,
      q: 1.41,
    };
    const coeffs = computeBiquadCoefficients(filter, 48000);
    const atCenter = evaluateBiquadMagnitudeDb(coeffs, 1000, 48000);
    const farAway = evaluateBiquadMagnitudeDb(coeffs, 50, 48000);

    expect(atCenter).toBeCloseTo(6.0, 2);
    expect(Math.abs(farAway)).toBeLessThan(0.15);
  });

  it('evaluates lowshelf and highshelf asymptotic gains accurately', () => {
    const lowShelf: EqFilter = {
      id: 'ls',
      enabled: true,
      type: 'lowshelf',
      frequency: 120,
      gain: 5.0,
      q: 0.7071,
    };
    const highShelf: EqFilter = {
      id: 'hs',
      enabled: true,
      type: 'highshelf',
      frequency: 8000,
      gain: -4.0,
      q: 0.7071,
    };

    const lsCoeffs = computeBiquadCoefficients(lowShelf, 48000);
    const hsCoeffs = computeBiquadCoefficients(highShelf, 48000);

    expect(evaluateBiquadMagnitudeDb(lsCoeffs, 20, 48000)).toBeCloseTo(5.0, 1);
    expect(evaluateBiquadMagnitudeDb(lsCoeffs, 10000, 48000)).toBeCloseTo(0.0, 1);
    expect(evaluateBiquadMagnitudeDb(hsCoeffs, 20000, 48000)).toBeCloseTo(-4.0, 0);
    expect(evaluateBiquadMagnitudeDb(hsCoeffs, 100, 48000)).toBeCloseTo(0.0, 1);
  });

  it('computes Auto-Preamp as 0 dB when all filters are cuts or disabled', () => {
    const cutsOnly: EqFilter[] = [
      { id: '1', enabled: true, type: 'peaking', frequency: 3000, gain: -4.5, q: 1.5 },
      { id: '2', enabled: false, type: 'peaking', frequency: 100, gain: 8.0, q: 1.0 },
    ];
    expect(computeAutoPreampDb(cutsOnly)).toBe(0);
    expect(computeAutoPreampDb([])).toBe(0);
  });

  it('computes Auto-Preamp matching the highest composite positive peak plus safety margin', () => {
    const overlappingBoosts: EqFilter[] = [
      { id: '1', enabled: true, type: 'peaking', frequency: 1000, gain: 4.0, q: 1.0 },
      { id: '2', enabled: true, type: 'peaking', frequency: 1000, gain: 3.0, q: 1.0 },
    ];
    // Composite peak at 1 kHz is +7.0 dB -> Auto-Preamp should be -7.1 dB (with 0.1 dB margin)
    const preamp = computeAutoPreampDb(overlappingBoosts, 48000, 0.1);
    expect(preamp).toBeCloseTo(-7.1, 1);

    // Ensure composite response + Auto-Preamp never exceeds 0 dB across 20 Hz - 20 kHz
    const freqs = generateLogFrequencies(512, 20, 20000);
    const resp = computeCompositeResponseDb(overlappingBoosts, freqs, 48000);
    for (let i = 0; i < resp.length; i++) {
      expect(resp[i]! + preamp).toBeLessThanOrEqual(0.01);
    }
  });

  it('catches narrow high-Q peaks in Auto-Preamp calculation', () => {
    const narrowPeak: EqFilter[] = [
      { id: '1', enabled: true, type: 'peaking', frequency: 5432, gain: 9.5, q: 12.0 },
    ];
    const preamp = computeAutoPreampDb(narrowPeak, 48000, 0.1);
    expect(preamp).toBeLessThanOrEqual(-9.5);
    expect(preamp).toBeGreaterThanOrEqual(-9.7);
  });

  it('computes ISO 226 compensation only below 100% volume and scales smoothly', () => {
    expect(computeIso226Compensation(100, 1)).toEqual({ bassBoostDb: 0, trebleBoostDb: 0 });
    expect(computeIso226Compensation(130, 1)).toEqual({ bassBoostDb: 0, trebleBoostDb: 0 });

    const quiet = computeIso226Compensation(30, 1);
    const medium = computeIso226Compensation(70, 1);
    expect(quiet.bassBoostDb).toBeGreaterThan(medium.bassBoostDb);
    expect(quiet.bassBoostDb).toBeGreaterThan(quiet.trebleBoostDb);
    expect(medium.trebleBoostDb).toBeGreaterThan(0);
  });

  it('computes volume-matched bypass gain offsetting preamp & average midband EQ', () => {
    const bassBoost: EqFilter[] = [
      { id: '1', enabled: true, type: 'lowshelf', frequency: 90, gain: 6.0, q: 0.7 },
    ];
    const preamp = computeAutoPreampDb(bassBoost);
    const matchDb = computeBypassMatchGainDb(bassBoost, preamp);
    // Bass boost barely affects 250Hz-4kHz mids, so processed mids are down by ~preamp (-6.1 dB)
    expect(matchDb).toBeLessThan(-4.5);
    expect(matchDb).toBeGreaterThan(-7.0);
  });
});
