import { findProfileById } from '../data/catalog';
import { computeAutoPreampDb } from '../dsp/biquad-math';
import type { EqFilter, EqProfile } from '../dsp/types';
import {
  matchDeviceRule,
  matchSiteRule,
  type PersistedState,
} from '../storage/storage';

export interface ResolvedAudioProfile {
  profile: EqProfile;
  filters: EqFilter[];
  manualPreampDb: number;
  effectivePreampDb: number;
  autoMatchedBy: 'site' | 'device' | null;
  autoMatchedLabel: string | null;
}

const FLAT_FALLBACK: EqProfile = {
  id: 'flat',
  name: 'Flat',
  type: 'iem',
  source: 'Built-in',
  preamp: 0,
  filters: [],
  isBuiltin: true,
};

/**
 * Resolves the active EQ profile for a given tab URL and system output device,
 * applying per-site URL rules -> output device rules -> manual active profile.
 */
export function resolveProfileForTab(
  state: PersistedState,
  tabUrl?: string
): ResolvedAudioProfile {
  let profile: EqProfile | undefined;
  let autoMatchedBy: 'site' | 'device' | null = null;
  let autoMatchedLabel: string | null = null;

  const siteRule = matchSiteRule(tabUrl, state.siteRules);
  if (siteRule) {
    const matched = findProfileById(siteRule.profileId, state.customProfiles);
    if (matched) {
      profile = matched;
      autoMatchedBy = 'site';
      autoMatchedLabel = siteRule.pattern;
    }
  }

  if (!profile) {
    const deviceRule = matchDeviceRule(state.lastOutputDeviceLabel, state.deviceRules);
    if (deviceRule) {
      const matched = findProfileById(deviceRule.profileId, state.customProfiles);
      if (matched) {
        profile = matched;
        autoMatchedBy = 'device';
        autoMatchedLabel = deviceRule.deviceMatch;
      }
    }
  }

  if (!profile) {
    profile = findProfileById(state.activeProfileId, state.customProfiles) ?? FLAT_FALLBACK;
  }

  // Only apply unsaved manual curve edits when no automation rule overrode the user's active profile
  const filters =
    autoMatchedBy === null && state.activeFiltersOverride
      ? state.activeFiltersOverride
      : profile.filters;

  const effectivePreampDb = state.dsp.autoPreamp
    ? computeAutoPreampDb(filters)
    : Math.min(0, profile.preamp);

  return {
    profile,
    filters,
    manualPreampDb: profile.preamp,
    effectivePreampDb,
    autoMatchedBy,
    autoMatchedLabel,
  };
}
