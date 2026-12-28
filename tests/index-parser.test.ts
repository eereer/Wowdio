import { describe, expect, it } from 'vitest';
import {
  buildParametricEqUrl,
  parseAutoEqIndexMarkdown,
} from '../src/data/index-parser';

describe('AutoEq INDEX.md parsing & source ranking', () => {
  const sampleMarkdown = `# Index
- [Sennheiser HD 600](./Rtings/over-ear/Sennheiser%20HD%20600) by Rtings
- [Sennheiser HD 600](./oratory1990/over-ear/Sennheiser%20HD%20600) by oratory1990
- [Sennheiser HD 600](./Innerfidelity/over-ear/Sennheiser%20HD%20600) by Innerfidelity
- [Truthear Hexa](./Super%20Review/in-ear/Truthear%20Hexa) by Super Review
- [Truthear Hexa](./crinacle/711%20in-ear/Truthear%20Hexa) by crinacle on 711
- [Truthear Hexa](./crinacle/Bruel%20&%20Kjaer%204620%20in-ear/Truthear%20Hexa) by crinacle on 4620
- [Apple AirPods Pro 2 (ANC mode)](./crinacle/711%20in-ear/Apple%20AirPods%20Pro%202%20(ANC%20mode)) by crinacle on 711
- [Samsung Galaxy Buds2 Pro](./oratory1990/in-ear/Samsung%20Galaxy%20Buds2%20Pro) by oratory1990
- [Duplicate (sample 2)](./crinacle/711%20in-ear/Duplicate%20(sample%202)) by crinacle on 711
`;

  it('deduplicates models and prioritizes Oratory1990 > Crinacle > Super* Review > RTINGS > Innerfidelity', () => {
    const entries = parseAutoEqIndexMarkdown(sampleMarkdown);
    // Sample duplicates are excluded, 4 unique models remain
    expect(entries).toHaveLength(4);

    const hd600 = entries.find((e) => e.name === 'Sennheiser HD 600');
    expect(hd600).toBeDefined();
    expect(hd600?.source).toBe('Oratory1990');
    expect(hd600?.type).toBe('over-ear');

    const hexa = entries.find((e) => e.name === 'Truthear Hexa');
    expect(hexa).toBeDefined();
    expect(hexa?.source).toBe('Crinacle');
    expect(hexa?.type).toBe('iem');
    // Prefer 4620/5128 rig over 711 within Crinacle
    expect(hexa?.path).toContain('4620');
  });

  it('classifies TWS models and handles parenthesized folder paths in raw URLs', () => {
    const entries = parseAutoEqIndexMarkdown(sampleMarkdown);
    const airpods = entries.find((e) => e.name.includes('AirPods Pro 2'));
    const buds = entries.find((e) => e.name.includes('Galaxy Buds2 Pro'));

    expect(airpods?.type).toBe('tws');
    expect(buds?.type).toBe('tws');

    const url = buildParametricEqUrl(airpods!);
    expect(url).toBe(
      'https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/crinacle/711%20in-ear/Apple%20AirPods%20Pro%202%20(ANC%20mode)/Apple%20AirPods%20Pro%202%20(ANC%20mode)%20ParametricEQ.txt'
    );
  });
});
