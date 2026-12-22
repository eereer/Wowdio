import type { AutoEqParseResult, EqFilter, FilterType } from './types';

const PREAMP_REGEX = /^\s*Preamp\s*:\s*([+-]?\d+(?:[.,]\d+)?)\s*dB\b/i;

// Matches EqualizerAPO / AutoEq / Squig.link parametric EQ lines:
// Filter 1: ON LSC Fc 105 Hz Gain 2.5 dB Q 0.70
// Filter 2: ON PK Fc 2400 Hz Gain -3.2 dB Q 1.41
// Filter 3: ON HSC Fc 10000 Hz Gain 1.5 dB Q 0.71
// Filter 4: OFF PK Fc 500 Hz Gain 1.0 dB Q 2.0
// Also supports LS / HS without Q (defaults to 0.7071)
const FILTER_REGEX =
  /^\s*Filter\s*(\d+)?\s*:\s*(ON|OFF)\s+(PK|PEQ|LSC|LS|HSC|HS)\s+Fc\s+(\d+(?:[.,]\d+)?)\s*Hz\s+Gain\s+([+-]?\d+(?:[.,]\d+)?)\s*dB(?:\s+Q\s+(\d+(?:[.,]\d+)?))?/i;

function parseNumber(raw: string): number {
  return Number.parseFloat(raw.replace(',', '.'));
}

function mapFilterCode(code: string): FilterType {
  const upper = code.toUpperCase();
  if (upper === 'LSC' || upper === 'LS') return 'lowshelf';
  if (upper === 'HSC' || upper === 'HS') return 'highshelf';
  return 'peaking';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Parses an EqualizerAPO ParametricEQ.txt string (from AutoEq, autoeq.app, or squig.link).
 */
export function parseAutoEqText(text: string): AutoEqParseResult {
  let preamp = 0;
  const filters: EqFilter[] = [];
  const warnings: string[] = [];

  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      continue;
    }

    const preampMatch = PREAMP_REGEX.exec(line);
    if (preampMatch?.[1] !== undefined) {
      const parsed = parseNumber(preampMatch[1]);
      if (Number.isFinite(parsed)) {
        preamp = clamp(parsed, -30, 12);
      }
      continue;
    }

    const filterMatch = FILTER_REGEX.exec(line);
    if (filterMatch) {
      const state = filterMatch[2]?.toUpperCase();
      const typeCode = filterMatch[3] ?? 'PK';
      const freqRaw = filterMatch[4];
      const gainRaw = filterMatch[5];
      const qRaw = filterMatch[6];

      if (!freqRaw || !gainRaw) continue;

      const frequency = parseNumber(freqRaw);
      const gain = parseNumber(gainRaw);
      const q = qRaw !== undefined ? parseNumber(qRaw) : 0.7071;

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

    if (/^\s*Filter\b/i.test(line)) {
      warnings.push(`Line ${i + 1}: unrecognized filter format "${line}"`);
    }
  }

  return { preamp, filters, warnings };
}

/**
 * Formats filters and preamp back into standard EqualizerAPO .txt format.
 */
export function formatAutoEqText(preamp: number, filters: readonly EqFilter[]): string {
  const lines: string[] = [`Preamp: ${preamp.toFixed(1)} dB`];
  filters.forEach((f, idx) => {
    const code = f.type === 'lowshelf' ? 'LSC' : f.type === 'highshelf' ? 'HSC' : 'PK';
    const state = f.enabled ? 'ON' : 'OFF';
    lines.push(
      `Filter ${idx + 1}: ${state} ${code} Fc ${Math.round(f.frequency)} Hz Gain ${f.gain.toFixed(1)} dB Q ${f.q.toFixed(2)}`
    );
  });
  return lines.join('\n');
}
