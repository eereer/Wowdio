import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  fuzzyScore,
  getStarterProfiles,
  searchCatalog,
} from '../src/data/catalog';
import {
  AUTO_BYPASS_PROFILE_ID,
  DEFAULT_PERSISTED_STATE,
  createExportBundle,
  matchDeviceRule,
  matchSiteRule,
  parseExportBundle,
  switchAbSlot,
  type DeviceRule,
  type SiteRule,
} from '../src/storage/storage';

describe('AutoEQ catalog, starter pack & fuzzy search', () => {
  it('loads starter pack utility presets + verified AutoEq models and full index', () => {
    const starters = getStarterProfiles();
    expect(starters.some((p) => p.id === 'flat')).toBe(true);
    expect(starters.some((p) => p.id === 'vocal-clarity')).toBe(true);
    expect(starters.some((p) => p.id === 'late-night-cinema')).toBe(true);
    expect(starters.some((p) => p.id === 'slowed-reverb')).toBe(true);

    const all = buildCatalog([]);
    expect(all.length).toBeGreaterThan(500);
    expect(all.some((e) => e.type === 'iem')).toBe(true);
    expect(all.some((e) => e.type === 'over-ear')).toBe(true);
    expect(all.some((e) => e.type === 'tws')).toBe(true);
  });

  it('pins favorite profiles to the top of search results', () => {
    const starters = getStarterProfiles();
    const hexa = starters.find((p) => p.name.toLowerCase().includes('hexa')) ?? starters[0]!;

    const results = searchCatalog({
      query: '',
      favorites: [hexa.id],
      recentIds: [],
      customProfiles: [],
      limit: 10,
    });

    expect(results[0]?.item.id).toBe(hexa.id);
    expect(results[0]?.isFavorite).toBe(true);
  });

  it('matches multi-token and subsequence queries cleanly', () => {
    expect(fuzzyScore('zero red', 'Truthear x Crinacle Zero:Red')).toBeGreaterThan(0);
    expect(fuzzyScore('hd600', 'Sennheiser HD 600')).toBeGreaterThan(0);
    expect(fuzzyScore('xm5', 'Sony WH-1000XM5')).toBeGreaterThan(0);
    expect(fuzzyScore('zzz_nonexistent', 'Moondrop Blessing 3')).toBe(0);
  });
});

describe('A/B compare slots, automation rules & JSON portability', () => {
  const siteRules: SiteRule[] = [
    { id: '1', pattern: 'youtube.com', profileId: 'vocal-clarity', enabled: true },
    { id: '2', pattern: 'meet.google.com', profileId: AUTO_BYPASS_PROFILE_ID, enabled: true },
    { id: '3', pattern: 'disabled.com', profileId: 'flat', enabled: false },
  ];

  it('matches site rules including Auto-Bypass', () => {
    expect(matchSiteRule('https://www.youtube.com/watch?v=123', siteRules)?.profileId).toBe(
      'vocal-clarity'
    );
    expect(matchSiteRule('https://meet.google.com/abc-defg-hij', siteRules)?.profileId).toBe(
      AUTO_BYPASS_PROFILE_ID
    );
    expect(matchSiteRule('https://disabled.com/page', siteRules)).toBeNull();
  });

  it('enforces opt-in gating on output device rules', () => {
    const devRules: DeviceRule[] = [
      { id: 'd1', deviceMatch: 'AirPods Pro', profileId: 'airpods', enabled: true },
    ];
    expect(matchDeviceRule('Apple AirPods Pro 2 Stereo', devRules, false)).toBeNull();
    expect(matchDeviceRule('Apple AirPods Pro 2 Stereo', devRules, true)?.profileId).toBe('airpods');
  });

  it('preserves independent state across A and B compare slots', () => {
    const initial = {
      ...structuredClone(DEFAULT_PERSISTED_STATE),
      activeProfileId: 'vocal-clarity',
      dsp: { ...structuredClone(DEFAULT_PERSISTED_STATE.dsp), eqMode: 'parametric' as const },
    };
    const onB = switchAbSlot(initial, 'B');
    expect(onB.activeSlot).toBe('B');
    expect(onB.slotA.profileId).toBe('vocal-clarity');

    const editedB = {
      ...onB,
      activeProfileId: 'slowed-reverb',
      dsp: { ...onB.dsp, eqMode: 'graphic' as const, graphicGains: [4, 2, 0, 0, 0, 0, 0, 0, 0, 0] },
    };
    const backToA = switchAbSlot(editedB, 'A');
    expect(backToA.activeSlot).toBe('A');
    expect(backToA.activeProfileId).toBe('vocal-clarity');
    expect(backToA.dsp.eqMode).toBe('parametric');
    expect(backToA.slotB.profileId).toBe('slowed-reverb');
    expect(backToA.slotB.graphicGains[0]).toBe(4);
  });

  it('round-trips JSON export and import cleanly', () => {
    const state = {
      ...structuredClone(DEFAULT_PERSISTED_STATE),
      favorites: ['flat'],
      siteRules,
      deviceAutoSwitchEnabled: true,
    };
    const json = JSON.stringify(createExportBundle(state));
    const parsed = parseExportBundle(json);
    expect(parsed.favorites).toEqual(['flat']);
    expect(parsed.siteRules).toHaveLength(3);
    expect(parsed.deviceAutoSwitchEnabled).toBe(true);
  });
});
