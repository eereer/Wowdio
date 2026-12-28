import { computeAutoPreampDb } from './biquad-math';
import {
  GRAPHIC_BAND_FREQUENCIES,
  graphicGainsToFilters,
  type AutoEqParseResult,
  type EqFilter,
  type FilterType,
} from './types';

const PREAMP_REGEX = /^\s*Preamp\s*:\s*([+-]?\d+(?:[.,]\d+)?)\s*dB\b/i;

// Matches EqualizerAPO / autoeq.app / squig.link ParametricEQ.txt lines:
// Filter 1: ON LSC Fc 105 Hz Gain 2.5 dB Q 0.70
// Filter 2: ON PK Fc 2400 Hz Gain -3.2 dB Q 1.41
// Filter 3: ON LP Fc 14000 Hz Q 0.71 (LP/HP have no Gain)
const PARAMETRIC_GAIN_REGEX =
  /^\s*Filter\s*(\d+)?\s*:\s*(ON|OFF)\s+(PK|PEQ|LSC|LS|HSC|HS)\s+Fc\s+(\d+(?:[.,]\d+)?)\s*Hz\s+Gain\s+([+-]?\d+(?:[.,]\d+)?)\s*dB(?:\s+Q\s+(\d+(?:[.,]\d+)?))?/i;

const PARAMETRIC_PASS_REGEX =
  /^\s*Filter\s*(\d+)?\s*:\s*(ON|OFF)\s+(LP|LPQ|HP|HPQ)\s+Fc\s+(\d+(?:[.,]\d+)?)\s*Hz(?:\s+Q\s+(\d+(?:[.,]\d+)?))?/i;

const GRAPHIC_EQ_PREFIX = /^\s*GraphicEQ\s*:\s*(.+)$/i;

function parseNumber(raw: string): number {
  return Number.parseFloat(raw.replace(',', '.'));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function mapFilterCode(code: string): FilterType {
  const upper = code.toUpperCase();
  if (upper === 'LSC' || upper === 'LS') return 'lowshelf';
  if (upper === 'HSC' || upper === 'HS') return 'highshelf';
  if (upper === 'LP' || upper === 'LPQ') return 'lowpass';
  if (upper === 'HP' || upper === 'HPQ') return 'highpass';
  return 'peaking';
}

/**
 * Resamples dense Wavelet GraphicEQ (freq, gain) pairs onto the 10 ISO octave bands
 * using log-frequency interpolation & local smoothing so the response translates accurately.
 */
export function resampleGraphicEqToIsoBands(
  points: ReadonlyArray<{ freq: number; gain: number }>
): number[] {
  if (points.length === 0) {
    return GRAPHIC_BAND_FREQUENCIES.map(() => 0);
  }

  const sorted = [...points].sort((a, b) => a.freq - b.freq);
  const logPts = sorted.map((p) => ({
    logF: Math.log10(Math.max(10, p.freq)),
    gain: p.gain,
  }));

  function sampleAt(freqHz: number): number {
    const target = Math.log10(freqHz);
    if (target <= logPts[0]!.logF) return logPts[0]!.gain;
    const last = logPts[logPts.length - 1]!;
    if (target >= last.logF) return last.gain;

    // Binary search for bracketing pair
    let lo = 0;
    let hi = logPts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (logPts[mid]!.logF <= target) lo = mid;
      else hi = mid;
    }
    const p0 = logPts[lo]!;
    const p1 = logPts[hi]!;
    const span = Math.max(1e-6, p1.logF - p0.logF);
    const t = (target - p0.logF) / span;
    return p0.gain + t * (p1.gain - p0.gain);
  }

  // Average over a +/- 0.25 octave window around each ISO band center for accurate smooth resampling
  return GRAPHIC_BAND_FREQUENCIES.map((center) => {
    const offsets = [-0.25, -0.125, 0, 0.125, 0.25];
    const weights = [0.12, 0.22, 0.32, 0.22, 0.12];
    let acc = 0;
    for (let i = 0; i < offsets.length; i++) {
      const f = center * Math.pow(2, offsets[i]!);
      acc += sampleAt(f) * weights[i]!;
    }
    return Math.round(clamp(acc, -15, 15) * 10) / 10;
  });
}

function parseWaveletGraphicEq(payload: string): AutoEqParseResult {
  const warnings: string[] = [];
  const pairs = payload.split(';');
  const points: Array<{ freq: number; gain: number }> = [];

  for (const rawPair of pairs) {
    const trimmed = rawPair.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) {
      warnings.push(`Ignored malformed GraphicEQ pair "${trimmed}"`);
      continue;
    }
    const freq = parseNumber(parts[0]!);
    const gain = parseNumber(parts[1]!);
    if (!Number.isFinite(freq) || !Number.isFinite(gain) || freq <= 0) {
      warnings.push(`Ignored invalid GraphicEQ values "${trimmed}"`);
      continue;
    }
    points.push({
      freq: clamp(freq, 10, 24000),
      gain: clamp(gain, -24, 24),
    });
  }

  if (points.length === 0) {
    return {
      format: 'unknown',
      preamp: 0,
      filters: [],
      warnings: warnings.length > 0 ? warnings : ['No valid GraphicEQ frequency/gain pairs found'],
    };
  }

  const graphicGains = resampleGraphicEqToIsoBands(points);
  const filters = graphicGainsToFilters(graphicGains);
  const preamp = computeAutoPreampDb(filters);

  return {
    format: 'graphic',
    preamp,
    filters,
    graphicGains,
    warnings,
  };
}

/**
 * Universal AutoEQ parser supporting:
 * 1) EqualizerAPO / autoeq.app / squig.link ParametricEQ.txt
 * 2) Wavelet GraphicEQ.txt (`GraphicEQ: 20 -1.2; 21 -1.1; ...`)
 */
export function parseAutoEqText(text: string): AutoEqParseResult {
  let preamp = 0;
  let hasExplicitPreamp = false;
  const filters: EqFilter[] = [];
  const warnings: string[] = [];

  const lines = text.split(/\r?\n/);

  // Detect Wavelet GraphicEQ line first (may be multi-line or single-line)
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const geqMatch = GRAPHIC_EQ_PREFIX.exec(line);
    if (geqMatch?.[1]) {
      return parseWaveletGraphicEq(geqMatch[1]);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const preampMatch = PREAMP_REGEX.exec(line);
    if (preampMatch?.[1] !== undefined) {
      const parsed = parseNumber(preampMatch[1]);
      if (Number.isFinite(parsed)) {
        preamp = clamp(parsed, -30, 12);
        hasExplicitPreamp = true;
      }
      continue;
    }

    const gainMatch = PARAMETRIC_GAIN_REGEX.exec(line);
    if (gainMatch) {
      const state = gainMatch[2]?.toUpperCase();
      const typeCode = gainMatch[3] ?? 'PK';
      const frequency = parseNumber(gainMatch[4]!);
      const gain = parseNumber(gainMatch[5]!);
      const q = gainMatch[6] !== undefined ? parseNumber(gainMatch[6]) : 0.7071;

      if (!Number.isFinite(frequency) || !Number.isFinite(gain) || !Number.isFinite(q)) {
        warnings.push(`Line ${i + 1}: ignored invalid numeric value`);
        continue;
      }
      if (frequency < 10 || frequency > 24000) {
        warnings.push(`Line ${i + 1}: frequency ${frequency} Hz clamped to 20-20000 Hz`);
      }

      filters.push({
        id: `f-${filters.length + 1}`,
        enabled: state !== 'OFF',
        type: mapFilterCode(typeCode),
        frequency: clamp(frequency, 20, 20000),
        gain: clamp(gain, -24, 24),
        q: clamp(q, 0.1, 18),
      });
      continue;
    }

    const passMatch = PARAMETRIC_PASS_REGEX.exec(line);
    if (passMatch) {
      const state = passMatch[2]?.toUpperCase();
      const typeCode = passMatch[3] ?? 'LP';
      const frequency = parseNumber(passMatch[4]!);
      const q = passMatch[5] !== undefined ? parseNumber(passMatch[5]) : 0.7071;

      if (!Number.isFinite(frequency) || !Number.isFinite(q)) {
        warnings.push(`Line ${i + 1}: ignored invalid LP/HP filter value`);
        continue;
      }

      filters.push({
        id: `f-${filters.length + 1}`,
        enabled: state !== 'OFF',
        type: mapFilterCode(typeCode),
        frequency: clamp(frequency, 20, 20000),
        gain: 0,
        q: clamp(q, 0.1, 18),
      });
      continue;
    }

    if (/^\s*Filter\b/i.test(line)) {
      warnings.push(`Line ${i + 1}: unrecognized filter format "${line}"`);
    }
  }

  if (filters.length === 0) {
    return {
      format: 'unknown',
      preamp,
      filters: [],
      warnings,
    };
  }

  return {
    format: 'parametric',
    preamp: hasExplicitPreamp ? preamp : computeAutoPreampDb(filters),
    filters,
    warnings,
  };
}

/**
 * Formats filters and preamp back into standard EqualizerAPO .txt format.
 */
export function formatAutoEqText(preamp: number, filters: readonly EqFilter[]): string {
  const lines: string[] = [`Preamp: ${preamp.toFixed(1)} dB`];
  filters.forEach((f, idx) => {
    const state = f.enabled ? 'ON' : 'OFF';
    if (f.type === 'lowpass' || f.type === 'highpass') {
      const code = f.type === 'lowpass' ? 'LPQ' : 'HPQ';
      lines.push(`Filter ${idx + 1}: ${state} ${code} Fc ${Math.round(f.frequency)} Hz Q ${f.q.toFixed(2)}`);
      return;
    }
    const code = f.type === 'lowshelf' ? 'LSC' : f.type === 'highshelf' ? 'HSC' : 'PK';
    lines.push(
      `Filter ${idx + 1}: ${state} ${code} Fc ${Math.round(f.frequency)} Hz Gain ${f.gain.toFixed(1)} dB Q ${f.q.toFixed(2)}`
    );
  });
  return lines.join('\n');
}
