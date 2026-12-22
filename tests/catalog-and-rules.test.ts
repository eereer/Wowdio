import { describe, expect, it } from 'vitest';
import { fuzzyScore, getBuiltinProfiles, searchProfiles } from '../src/data/catalog';
import {
  DEFAULT_PERSISTED_STATE,
  createExportBundle,
  matchDeviceRule,
  matchSiteRule,
  parseExportBundle,
  type DeviceRule,
  type SiteRule,
} from '../src/storage/storage';

describe('catalog & fuzzy search', () => {
  it('loads starter pack and AutoEq database with Flat and popular IEMs', () => {
    const builtins = getBuiltinProfiles();
    expect(builtins.length).toBeGreaterThan(50);
    expect(builtins.some((p) => p.id === 'flat')).toBe(true);
    expect(builtins.some((p) => p.name.toLowerCase().includes('moondrop chu'))).toBe(true);
    expect(builtins.some((p) => p.name.toLowerCase().includes('truthear hexa'))).toBe(true);
    expect(builtins.some((p) => p.type === 'iem')).toBe(true);
    expect(builtins.some((p) => p.type === 'over-ear')).toBe(true);
    expect(builtins.some((p) => p.type === 'tws')).toBe(true);
  });

  it('pins favorite profiles to the top of search results', () => {
    const builtins = getBuiltinProfiles();
    const s12 = builtins.find((p) => p.name.toLowerCase().includes('s12'));
    expect(s12).toBeDefined();

    const results = searchProfiles({
      query: '',
      favorites: [s12!.id],
      recentIds: [],
      customProfiles: [],
      limit: 10,
    });

    expect(results[0]?.profile.id).toBe(s12!.id);
    expect(results[0]?.isFavorite).toBe(true);
  });

  it('matches multi-token and subsequence fuzzy queries accurately', () => {
    expect(fuzzyScore('zero red', 'Truthear x Crinacle Zero:Red')).toBeGreaterThan(0);
    expect(fuzzyScore('ie200', 'Sennheiser IE 200')).toBeGreaterThan(0);
    expect(fuzzyScore('xyznotreal', 'Moondrop Blessing 3')).toBe(0);
  });
});

describe('automation rule matching & JSON backup', () => {
  const siteRules: SiteRule[] = [
    { id: '1', pattern: 'youtube.com', profileId: 'vocal-boost', enabled: true },
    { id: '2', pattern: 'open.spotify.com', profileId: 'truthear-hexa-oratory1990', enabled: true },
    { id: '3', pattern: 'disabled.com', profileId: 'flat', enabled: false },
  ];

  it('matches bare domains, subdomains, and exact hosts', () => {
    expect(matchSiteRule('https://www.youtube.com/watch?v=123', siteRules)?.profileId).toBe('vocal-boost');
    expect(matchSiteRule('https://open.spotify.com/track/abc', siteRules)?.profileId).toBe(
      'truthear-hexa-oratory1990'
    );
    expect(matchSiteRule('https://disabled.com/page', siteRules)).toBeNull();
    expect(matchSiteRule('https://example.org/', siteRules)).toBeNull();
  });

  it('matches output device labels case-insensitively', () => {
    const devRules: DeviceRule[] = [
      { id: 'd1', deviceMatch: 'AirPods Pro', profileId: 'airpods', enabled: true },
      { id: 'd2', deviceMatch: 'FiiO K7', profileId: 'hexa', enabled: false },
    ];
    expect(matchDeviceRule('Default - Apple AirPods Pro 2 Stereo', devRules)?.profileId).toBe('airpods');
    expect(matchDeviceRule('Speakers (FiiO K7 USB Audio)', devRules)).toBeNull();
  });

  it('round-trips JSON export and import cleanly', () => {
    const state = {
      ...DEFAULT_PERSISTED_STATE,
      favorites: ['flat'],
      siteRules,
    };
    const json = JSON.stringify(createExportBundle(state));
    const parsed = parseExportBundle(json);
    expect(parsed.favorites).toEqual(['flat']);
    expect(parsed.siteRules).toHaveLength(3);
  });
});
