import { describe, expect, it } from 'vitest';
import { formatAutoEqText, parseAutoEqText } from '../src/dsp/autoeq-parser';

describe('parseAutoEqText', () => {
  it('parses standard AutoEq EqualizerAPO ParametricEQ.txt blocks', () => {
    const sample = `
Preamp: -6.6 dB
Filter 1: ON LSC Fc 105 Hz Gain 8.2 dB Q 0.70
Filter 2: ON PK Fc 105 Hz Gain -6.9 dB Q 0.37
Filter 3: ON PK Fc 8263 Hz Gain 6.3 dB Q 1.29
Filter 4: ON HSC Fc 10000 Hz Gain -6.4 dB Q 0.70
`;
    const result = parseAutoEqText(sample);
    expect(result.warnings).toHaveLength(0);
    expect(result.preamp).toBe(-6.6);
    expect(result.filters).toHaveLength(4);
    expect(result.filters[0]).toMatchObject({
      enabled: true,
      type: 'lowshelf',
      frequency: 105,
      gain: 8.2,
      q: 0.7,
    });
    expect(result.filters[1]).toMatchObject({
      enabled: true,
      type: 'peaking',
      frequency: 105,
      gain: -6.9,
      q: 0.37,
    });
    expect(result.filters[3]).toMatchObject({
      enabled: true,
      type: 'highshelf',
      frequency: 10000,
      gain: -6.4,
      q: 0.7,
    });
  });

  it('handles OFF filters, LS/HS without Q, comments, and comma decimals', () => {
    const sample = `
# squig.link export
Preamp: -4,2 dB
Filter 1: ON LS Fc 80 Hz Gain 3,5 dB
Filter 2: OFF PK Fc 2500 Hz Gain -2.0 dB Q 1.5
Filter 3: ON HS Fc 12000 Hz Gain +1.5 dB
`;
    const result = parseAutoEqText(sample);
    expect(result.preamp).toBe(-4.2);
    expect(result.filters).toHaveLength(3);
    expect(result.filters[0]?.type).toBe('lowshelf');
    expect(result.filters[0]?.q).toBeCloseTo(0.7071, 3);
    expect(result.filters[1]?.enabled).toBe(false);
    expect(result.filters[2]?.type).toBe('highshelf');
    expect(result.filters[2]?.gain).toBe(1.5);
  });

  it('clamps extreme values and warns on malformed filter lines', () => {
    const sample = `
Preamp: -2.0 dB
Filter 1: ON PK Fc 5 Hz Gain 50 dB Q 100
Filter 2: INVALID LINE HERE
`;
    const result = parseAutoEqText(sample);
    expect(result.filters).toHaveLength(1);
    expect(result.filters[0]?.frequency).toBe(20);
    expect(result.filters[0]?.gain).toBe(24);
    expect(result.filters[0]?.q).toBe(18);
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('round-trips filters through formatAutoEqText', () => {
    const original = `Preamp: -5.4 dB
Filter 1: ON LSC Fc 105 Hz Gain 4.5 dB Q 0.71
Filter 2: ON PK Fc 3200 Hz Gain -2.8 dB Q 2.10
Filter 3: ON HSC Fc 10000 Hz Gain 1.2 dB Q 0.70`;

    const parsed = parseAutoEqText(original);
    const formatted = formatAutoEqText(parsed.preamp, parsed.filters);
    const reparsed = parseAutoEqText(formatted);

    expect(reparsed.preamp).toBeCloseTo(parsed.preamp, 1);
    expect(reparsed.filters).toHaveLength(parsed.filters.length);
    for (let i = 0; i < parsed.filters.length; i++) {
      expect(reparsed.filters[i]?.type).toBe(parsed.filters[i]?.type);
      expect(reparsed.filters[i]?.frequency).toBeCloseTo(parsed.filters[i]!.frequency, 0);
      expect(reparsed.filters[i]?.gain).toBeCloseTo(parsed.filters[i]!.gain, 1);
      expect(reparsed.filters[i]?.q).toBeCloseTo(parsed.filters[i]!.q, 2);
    }
  });
});
