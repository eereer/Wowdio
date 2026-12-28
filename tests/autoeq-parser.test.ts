import { describe, expect, it } from 'vitest';
import {
  formatAutoEqText,
  parseAutoEqText,
  resampleGraphicEqToIsoBands,
} from '../src/dsp/autoeq-parser';

describe('parseAutoEqText — ParametricEQ & Wavelet GraphicEQ', () => {
  it('parses EqualizerAPO ParametricEQ.txt including PK, LSC, HSC, LP, and HP filters', () => {
    const sample = `
Preamp: -6.6 dB
Filter 1: ON LSC Fc 105 Hz Gain 8.2 dB Q 0.70
Filter 2: ON PK Fc 2400 Hz Gain -3.5 dB Q 1.41
Filter 3: ON HSC Fc 10000 Hz Gain -6.4 dB Q 0.70
Filter 4: ON HP Fc 30 Hz Q 0.71
Filter 5: ON LPQ Fc 16000 Hz Q 0.80
`;
    const result = parseAutoEqText(sample);
    expect(result.format).toBe('parametric');
    expect(result.warnings).toHaveLength(0);
    expect(result.preamp).toBe(-6.6);
    expect(result.filters).toHaveLength(5);
    expect(result.filters[0]).toMatchObject({ type: 'lowshelf', frequency: 105, gain: 8.2, q: 0.7 });
    expect(result.filters[1]).toMatchObject({ type: 'peaking', frequency: 2400, gain: -3.5, q: 1.41 });
    expect(result.filters[3]).toMatchObject({ type: 'highpass', frequency: 30, q: 0.71 });
    expect(result.filters[4]).toMatchObject({ type: 'lowpass', frequency: 16000, q: 0.8 });
  });

  it('parses Wavelet GraphicEQ.txt and resamples accurately onto the 10 ISO bands', () => {
    const wavelet =
      'GraphicEQ: 20 4.0; 31 4.0; 62 3.5; 125 2.0; 250 0.0; 500 -1.5; 1000 -2.0; 2000 0.5; 4000 3.0; 8000 2.0; 16000 -1.0; 20000 -1.5';
    const result = parseAutoEqText(wavelet);
    expect(result.format).toBe('graphic');
    expect(result.warnings).toHaveLength(0);
    expect(result.graphicGains).toHaveLength(10);
    expect(result.filters).toHaveLength(10);
    // Low bass around 31 Hz should be ~+4.0 dB, 1 kHz dip should be ~-2.0 dB, 4 kHz boost ~+2.5 to +3 dB
    expect(result.graphicGains![0]).toBeGreaterThan(3.5);
    expect(result.graphicGains![5]).toBeLessThan(-1.2);
    expect(result.graphicGains![7]).toBeGreaterThan(1.8);
    // Auto-preamp should be negative to compensate positive boosts
    expect(result.preamp).toBeLessThan(-2.5);
  });

  it('handles malformed lines, OFF filters, comma decimals, and empty/garbage input gracefully', () => {
    const sample = `
# squig.link export
Preamp: -4,2 dB
Filter 1: ON LS Fc 80 Hz Gain 3,5 dB
Filter 2: OFF PK Fc 2500 Hz Gain -2.0 dB Q 1.5
Filter 3: BROKEN GARBAGE LINE
Filter 4: ON PK Fc 5 Hz Gain 99 dB Q 100
`;
    const result = parseAutoEqText(sample);
    expect(result.format).toBe('parametric');
    expect(result.preamp).toBe(-4.2);
    expect(result.filters).toHaveLength(3);
    expect(result.filters[0]?.q).toBeCloseTo(0.7071, 3);
    expect(result.filters[1]?.enabled).toBe(false);
    expect(result.filters[2]?.frequency).toBe(20);
    expect(result.filters[2]?.gain).toBe(24);
    expect(result.filters[2]?.q).toBe(18);
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);

    const garbage = parseAutoEqText('hello world nothing valid here');
    expect(garbage.format).toBe('unknown');
    expect(garbage.filters).toHaveLength(0);

    const badGeq = parseAutoEqText('GraphicEQ: notanumber; -50 abc');
    expect(badGeq.format).toBe('unknown');
    expect(badGeq.warnings.length).toBeGreaterThan(0);
  });

  it('round-trips filters through formatAutoEqText and handles empty resampling', () => {
    expect(resampleGraphicEqToIsoBands([])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    const original = `Preamp: -5.4 dB
Filter 1: ON LSC Fc 105 Hz Gain 4.5 dB Q 0.71
Filter 2: ON PK Fc 3200 Hz Gain -2.8 dB Q 2.10
Filter 3: ON HPQ Fc 40 Hz Q 0.71`;

    const parsed = parseAutoEqText(original);
    const formatted = formatAutoEqText(parsed.preamp, parsed.filters);
    const reparsed = parseAutoEqText(formatted);

    expect(reparsed.preamp).toBeCloseTo(parsed.preamp, 1);
    expect(reparsed.filters).toHaveLength(3);
    expect(reparsed.filters[2]?.type).toBe('highpass');
  });
});
