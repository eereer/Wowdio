import type { ReverbSpace } from './types';

export interface StereoIrBuffers {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  length: number;
}

interface SpaceRecipe {
  preDelayMs: number;
  earlyCount: number;
  earlySpanMs: number;
  earlyGain: number;
  decayShape: number; // Exponential curve exponent
  hfDamping: number;  // One-pole low-pass damping coefficient (0.05 = bright, 0.75 = warm/dark)
  diffusion: number;  // Attack bloom envelope
  stereoWidth: number;
  seed: number;
}

const SPACE_RECIPES: Record<ReverbSpace, SpaceRecipe> = {
  room: {
    preDelayMs: 6,
    earlyCount: 8,
    earlySpanMs: 28,
    earlyGain: 0.42,
    decayShape: 1.05,
    hfDamping: 0.35,
    diffusion: 0.006,
    stereoWidth: 0.75,
    seed: 1013,
  },
  hall: {
    preDelayMs: 18,
    earlyCount: 12,
    earlySpanMs: 55,
    earlyGain: 0.34,
    decayShape: 1.0,
    hfDamping: 0.42,
    diffusion: 0.022,
    stereoWidth: 0.92,
    seed: 2027,
  },
  cathedral: {
    preDelayMs: 32,
    earlyCount: 16,
    earlySpanMs: 85,
    earlyGain: 0.28,
    decayShape: 0.92,
    hfDamping: 0.55,
    diffusion: 0.048,
    stereoWidth: 1.0,
    seed: 3037,
  },
  plate: {
    preDelayMs: 2,
    earlyCount: 6,
    earlySpanMs: 16,
    earlyGain: 0.22,
    decayShape: 1.0,
    hfDamping: 0.16,
    diffusion: 0.003,
    stereoWidth: 0.88,
    seed: 4049,
  },
  dreamy: {
    preDelayMs: 28,
    earlyCount: 10,
    earlySpanMs: 75,
    earlyGain: 0.24,
    decayShape: 0.85,
    hfDamping: 0.62,
    diffusion: 0.085,
    stereoWidth: 1.0,
    seed: 5059,
  },
};

/** Deterministic mulberry32 PRNG for repeatable, click-free IRs */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Procedurally generates a stereo impulse response for ConvolverNode.
 * Guaranteed finite, non-NaN, properly normalized, and decayed smoothly over `decaySec`.
 */
export function generateReverbIrBuffers(
  sampleRate: number,
  space: ReverbSpace,
  decaySec: number
): StereoIrBuffers {
  const safeRate = Math.max(8000, Math.min(192000, Math.round(sampleRate || 48000)));
  const clampedDecay = Math.max(0.4, Math.min(6.0, Number.isFinite(decaySec) ? decaySec : 1.8));
  const recipe = SPACE_RECIPES[space] ?? SPACE_RECIPES.hall;

  const length = Math.max(256, Math.round(safeRate * clampedDecay));
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const rngL = createRng(recipe.seed);
  const rngR = createRng(recipe.seed ^ 0x9e3779b9);

  const preDelaySamples = Math.min(
    Math.floor(length * 0.2),
    Math.round((recipe.preDelayMs / 1000) * safeRate)
  );

  // 1. Early reflections (decorrelated stereo taps)
  for (let i = 0; i < recipe.earlyCount; i++) {
    const frac = (i + 1) / (recipe.earlyCount + 1);
    const jitterL = (rngL() - 0.5) * 0.004 * safeRate;
    const jitterR = (rngR() - 0.5) * 0.004 * safeRate;
    const baseSample = preDelaySamples + Math.round(frac * (recipe.earlySpanMs / 1000) * safeRate);
    const idxL = Math.max(0, Math.min(length - 1, Math.round(baseSample + jitterL)));
    const idxR = Math.max(0, Math.min(length - 1, Math.round(baseSample + jitterR)));
    const tapAmp = recipe.earlyGain * Math.pow(1 - frac * 0.65, 1.3);
    left[idxL] = (left[idxL] ?? 0) + (rngL() > 0.5 ? tapAmp : -tapAmp);
    right[idxR] = (right[idxR] ?? 0) + (rngR() > 0.5 ? tapAmp : -tapAmp);
  }

  // 2. Late diffuse reverberation tail (RT60 = -60 dB at clampedDecay => exp(-6.907755 * t / decay))
  const ln1000 = 6.907755278982137;
  const attackSamples = Math.max(1, Math.round(recipe.diffusion * safeRate));
  const tailLen = Math.max(1, length - preDelaySamples);

  let lpL = 0;
  let lpR = 0;

  for (let i = preDelaySamples; i < length; i++) {
    const rel = i - preDelaySamples;
    const normT = rel / tailLen; // 0 -> 1

    // Smooth bloom envelope for halls/cathedrals/dreamy spaces
    const attackEnv = rel < attackSamples ? rel / attackSamples : 1;
    // Exponential RT60 decay envelope
    const decayEnv = Math.exp(-ln1000 * Math.pow(normT, recipe.decayShape));
    // Smooth cosine fadeout over final 2% to eliminate truncation clicks
    const fadeTail = normT > 0.98 ? 0.5 * (1 + Math.cos(((normT - 0.98) / 0.02) * Math.PI)) : 1;

    const env = attackEnv * decayEnv * fadeTail;

    // White noise stereo pair with mild cross-blend controlling stereo width
    const nL = rngL() * 2 - 1;
    const nR = rngR() * 2 - 1;
    const mid = 0.5 * (nL + nR);
    const side = 0.5 * (nL - nR) * recipe.stereoWidth;
    const rawL = mid + side;
    const rawR = mid - side;

    // Progressive high-frequency air absorption damping along the tail
    const damp = Math.min(0.92, recipe.hfDamping * (0.45 + 0.55 * normT));
    lpL = lpL * damp + rawL * (1 - damp);
    lpR = lpR * damp + rawR * (1 - damp);

    left[i] = (left[i] ?? 0) + lpL * env;
    right[i] = (right[i] ?? 0) + lpR * env;
  }

  // 3. RMS-aware normalization so wet level stays consistent across spaces & decay times
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    const l = left[i]!;
    const r = right[i]!;
    sumSq += l * l + r * r;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, length * 2));
  const targetRms = 0.055;
  const normGain = rms > 1e-6 ? Math.min(2.5, targetRms / rms) : 1;

  for (let i = 0; i < length; i++) {
    left[i] = Math.max(-1, Math.min(1, left[i]! * normGain));
    right[i] = Math.max(-1, Math.min(1, right[i]! * normGain));
  }

  return { left, right, sampleRate: safeRate, length };
}

/**
 * Wraps generated stereo IR Float32Arrays in a Web Audio API AudioBuffer.
 */
export function createReverbAudioBuffer(
  context: BaseAudioContext,
  space: ReverbSpace,
  decaySec: number
): AudioBuffer {
  const ir = generateReverbIrBuffers(context.sampleRate, space, decaySec);
  const buffer = context.createBuffer(2, ir.length, ir.sampleRate);
  buffer.copyToChannel(new Float32Array(ir.left), 0);
  buffer.copyToChannel(new Float32Array(ir.right), 1);
  return buffer;
}
