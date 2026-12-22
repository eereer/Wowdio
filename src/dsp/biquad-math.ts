import type { EqFilter } from './types';

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

const DEFAULT_SAMPLE_RATE = 48000;

/**
 * Computes normalized RBJ Audio EQ Cookbook digital biquad coefficients matching
 * the Web Audio API BiquadFilterNode specification (W3C Web Audio spec).
 */
export function computeBiquadCoefficients(
  filter: Pick<EqFilter, 'type' | 'frequency' | 'gain' | 'q'>,
  sampleRate = DEFAULT_SAMPLE_RATE
): BiquadCoefficients {
  const nyquist = sampleRate / 2;
  const freq = Math.min(Math.max(filter.frequency, 10), nyquist * 0.995);
  const q = Math.max(filter.q, 0.05);
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, filter.gain / 40);

  if (filter.type === 'peaking') {
    const alpha = sinW0 / (2 * q);
    const b0 = 1 + alpha * A;
    const b1 = -2 * cosW0;
    const b2 = 1 - alpha * A;
    const a0 = 1 + alpha / A;
    const a1 = -2 * cosW0;
    const a2 = 1 - alpha / A;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a0: 1, a1: a1 / a0, a2: a2 / a0 };
  }

  // W3C Web Audio API uses S = 1 for BiquadFilterNode lowshelf/highshelf, while
  // EqualizerAPO LSC/HSC uses Q directly (where alpha = sin(w0)/(2*Q) or slope formula).
  // For shelf filters, alpha_Q = sin(w0) / (2 * Q) smoothly maps Q=0.7071 -> S=1.
  const sqrtA = Math.sqrt(A);
  const alpha = sinW0 / (2 * q);

  if (filter.type === 'lowshelf') {
    const b0 = A * (A + 1 - (A - 1) * cosW0 + 2 * sqrtA * alpha);
    const b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    const b2 = A * (A + 1 - (A - 1) * cosW0 - 2 * sqrtA * alpha);
    const a0 = A + 1 + (A - 1) * cosW0 + 2 * sqrtA * alpha;
    const a1 = -2 * (A - 1 + (A + 1) * cosW0);
    const a2 = A + 1 + (A - 1) * cosW0 - 2 * sqrtA * alpha;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a0: 1, a1: a1 / a0, a2: a2 / a0 };
  }

  // highshelf
  const b0 = A * (A + 1 + (A - 1) * cosW0 + 2 * sqrtA * alpha);
  const b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
  const b2 = A * (A + 1 + (A - 1) * cosW0 - 2 * sqrtA * alpha);
  const a0 = A + 1 - (A - 1) * cosW0 + 2 * sqrtA * alpha;
  const a1 = 2 * (A - 1 - (A + 1) * cosW0);
  const a2 = A + 1 - (A - 1) * cosW0 - 2 * sqrtA * alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a0: 1, a1: a1 / a0, a2: a2 / a0 };
}

/**
 * Evaluates |H(e^{jw})| in dB for a single biquad filter at the given frequency.
 */
export function evaluateBiquadMagnitudeDb(
  coeffs: BiquadCoefficients,
  frequencyHz: number,
  sampleRate = DEFAULT_SAMPLE_RATE
): number {
  const w = (2 * Math.PI * frequencyHz) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);

  const numRe = coeffs.b0 + coeffs.b1 * cosW + coeffs.b2 * cos2W;
  const numIm = -(coeffs.b1 * sinW + coeffs.b2 * sin2W);
  const denRe = 1 + coeffs.a1 * cosW + coeffs.a2 * cos2W;
  const denIm = -(coeffs.a1 * sinW + coeffs.a2 * sin2W);

  const magSq = (numRe * numRe + numIm * numIm) / Math.max(denRe * denRe + denIm * denIm, 1e-18);
  return 10 * Math.log10(Math.max(magSq, 1e-18));
}

/**
 * Generates logarithmically spaced frequencies between minHz and maxHz.
 */
export function generateLogFrequencies(
  points = 256,
  minHz = 20,
  maxHz = 20000
): Float32Array {
  const freqs = new Float32Array(points);
  const logMin = Math.log10(minHz);
  const logMax = Math.log10(maxHz);
  for (let i = 0; i < points; i++) {
    const t = points === 1 ? 0 : i / (points - 1);
    freqs[i] = Math.pow(10, logMin + t * (logMax - logMin));
  }
  return freqs;
}

/**
 * Computes the composite magnitude response in dB across all enabled filters
 * at each frequency in `frequencies`.
 */
export function computeCompositeResponseDb(
  filters: readonly EqFilter[],
  frequencies: Float32Array | readonly number[],
  sampleRate = DEFAULT_SAMPLE_RATE
): Float32Array {
  const result = new Float32Array(frequencies.length);
  const active = filters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-4);
  if (active.length === 0) {
    return result;
  }

  const coeffList = active.map((f) => computeBiquadCoefficients(f, sampleRate));

  for (let i = 0; i < frequencies.length; i++) {
    const hz = frequencies[i]!;
    let sumDb = 0;
    for (let j = 0; j < coeffList.length; j++) {
      sumDb += evaluateBiquadMagnitudeDb(coeffList[j]!, hz, sampleRate);
    }
    result[i] = sumDb;
  }

  return result;
}

const PREAMP_GRID = generateLogFrequencies(512, 20, 20000);

/**
 * Auto-Preamp: scans the composite frequency response from 20 Hz to 20 kHz,
 * finds the highest positive peak in dB, and returns an equal negative gain
 * (<= 0 dB) with a small safety margin (0.1 dB) to prevent digital clipping.
 */
export function computeAutoPreampDb(
  filters: readonly EqFilter[],
  sampleRate = DEFAULT_SAMPLE_RATE,
  headroomMarginDb = 0.1
): number {
  const active = filters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-4);
  if (active.length === 0) {
    return 0;
  }

  // Evaluate both the log grid and every filter's exact center frequency so narrow high-Q peaks are never missed
  const extraFreqs = active.map((f) => f.frequency);
  const allFreqs = new Float32Array(PREAMP_GRID.length + extraFreqs.length);
  allFreqs.set(PREAMP_GRID, 0);
  for (let i = 0; i < extraFreqs.length; i++) {
    allFreqs[PREAMP_GRID.length + i] = extraFreqs[i]!;
  }

  const response = computeCompositeResponseDb(active, allFreqs, sampleRate);
  let maxPeakDb = 0;
  for (let i = 0; i < response.length; i++) {
    const db = response[i]!;
    if (db > maxPeakDb) {
      maxPeakDb = db;
    }
  }

  if (maxPeakDb <= 0.01) {
    return 0;
  }

  return -Math.round((maxPeakDb + headroomMarginDb) * 100) / 100;
}

/**
 * Converts decibels to linear amplitude gain.
 */
export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Converts linear amplitude to dBFS (clamped at -120 dBFS).
 */
export function linearToDb(linear: number): number {
  if (linear <= 1e-6) return -120;
  return 20 * Math.log10(linear);
}

/**
 * Computes approximate ISO 226 equal-loudness bass & treble shelf compensation
 * when listening below 100% volume. Returns { bassBoostDb, trebleBoostDb }.
 */
export function computeIso226Compensation(
  volumePercent: number,
  strength: number
): { bassBoostDb: number; trebleBoostDb: number } {
  if (volumePercent >= 100 || strength <= 0) {
    return { bassBoostDb: 0, trebleBoostDb: 0 };
  }

  // Normalized attenuation factor as volume drops from 100% down toward 10%
  const clampedVol = Math.max(5, Math.min(100, volumePercent));
  const attenuationDb = -20 * Math.log10(clampedVol / 100); // 0 dB at 100%, ~20 dB at 10%
  const normalized = Math.min(1, attenuationDb / 24);
  const clampedStrength = Math.max(0, Math.min(1, strength));

  // Per ISO 226:2003, low frequencies lose perceived loudness much faster than mids,
  // and high frequencies lose loudness moderately at quiet playback levels.
  const bassBoostDb = Math.round(normalized * 9.5 * clampedStrength * 100) / 100;
  const trebleBoostDb = Math.round(normalized * 3.8 * clampedStrength * 100) / 100;

  return { bassBoostDb, trebleBoostDb };
}

/**
 * Computes a perceived loudness matching gain offset (in dB) for A/B Bypass
 * by averaging the EQ response across the mid-band (250 Hz - 4 kHz) plus preamp,
 * so toggling A/B feels volume-matched without sudden loudness jumps.
 */
export function computeBypassMatchGainDb(
  filters: readonly EqFilter[],
  appliedPreampDb: number,
  sampleRate = DEFAULT_SAMPLE_RATE
): number {
  const midBand = generateLogFrequencies(32, 250, 4000);
  const response = computeCompositeResponseDb(filters, midBand, sampleRate);
  let sum = 0;
  for (let i = 0; i < response.length; i++) {
    sum += response[i]!;
  }
  const avgMidDb = sum / response.length;
  // The processed path has effective mid-band level ~(appliedPreampDb + avgMidDb).
  // Matching the bypass path to that level (clamped sensibly) prevents jarring A/B jumps.
  return Math.max(-18, Math.min(6, appliedPreampDb + avgMidDb));
}
