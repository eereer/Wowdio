import { findStarterOrCustomProfile } from '../data/catalog';
import { computeAutoPreampDb } from '../dsp/biquad-math';
import {
  graphicGainsToFilters,
  type DspSettings,
  type EqFilter,
  type EqProfile,
} from '../dsp/types';
import { getCachedProfile } from '../storage/autoeq-db';
import {
  AUTO_BYPASS_PROFILE_ID,
  matchDeviceRule,
  matchSiteRule,
  type PersistedState,
} from '../storage/storage';

export interface ResolvedAudioProfile {
  profile: EqProfile;
  filters: EqFilter[];
  effectiveEqFilters: EqFilter[];
  manualPreampDb: number;
  effectivePreampDb: number;
  autoMatchedBy: 'site' | 'device' | null;
  autoMatchedLabel: string | null;
  autoBypassed: boolean;
  effectiveDsp: DspSettings;
}

const FLAT_FALLBACK: EqProfile = {
  id: 'flat',
  name: 'Flat',
  type: 'iem',
  source: 'Utility',
  preamp: 0,
  filters: [],
  isBuiltin: true,
  isUtility: true,
};

function findSyncProfile(state: PersistedState, id: string): EqProfile | undefined {
  if (state.activeProfileSnapshot && state.activeProfileSnapshot.id === id) {
    return state.activeProfileSnapshot;
  }
  return findStarterOrCustomProfile(id, state.customProfiles);
}

/**
 * Synchronous profile resolver for instant UI rendering (uses activeProfileSnapshot,
 * custom profiles, and starter pack).
 */
export function resolveProfileForTabSync(
  state: PersistedState,
  tabUrl?: string
): ResolvedAudioProfile {
  return buildResolved(state, tabUrl, (id) => findSyncProfile(state, id));
}

/**
 * Async profile resolver that also consults the IndexedDB AutoEQ profile cache
 * (used by background workers when applying site/device automation rules).
 */
export async function resolveProfileForTabAsync(
  state: PersistedState,
  tabUrl?: string
): Promise<ResolvedAudioProfile> {
  const siteRule = matchSiteRule(tabUrl, state.siteRules);
  const deviceRule = !siteRule
    ? matchDeviceRule(state.lastOutputDeviceLabel, state.deviceRules, state.deviceAutoSwitchEnabled)
    : null;

  const targetId =
    siteRule && siteRule.profileId !== AUTO_BYPASS_PROFILE_ID
      ? siteRule.profileId
      : deviceRule
        ? deviceRule.profileId
        : state.activeProfileId;

  const cached = findSyncProfile(state, targetId) ?? (await getCachedProfile(targetId)) ?? undefined;

  return buildResolved(state, tabUrl, (id) =>
    id === targetId ? cached : findSyncProfile(state, id)
  );
}

function buildResolved(
  state: PersistedState,
  tabUrl: string | undefined,
  lookup: (id: string) => EqProfile | undefined
): ResolvedAudioProfile {
  let profile: EqProfile | undefined;
  let autoMatchedBy: 'site' | 'device' | null = null;
  let autoMatchedLabel: string | null = null;
  let autoBypassed = false;

  const siteRule = matchSiteRule(tabUrl, state.siteRules);
  if (siteRule) {
    if (siteRule.profileId === AUTO_BYPASS_PROFILE_ID) {
      autoBypassed = true;
      autoMatchedBy = 'site';
      autoMatchedLabel = `${siteRule.pattern} (Auto-Bypass)`;
      profile = lookup(state.activeProfileId) ?? FLAT_FALLBACK;
    } else {
      const matched = lookup(siteRule.profileId);
      if (matched) {
        profile = matched;
        autoMatchedBy = 'site';
        autoMatchedLabel = siteRule.pattern;
      }
    }
  }

  if (!profile && !autoBypassed) {
    const deviceRule = matchDeviceRule(
      state.lastOutputDeviceLabel,
      state.deviceRules,
      state.deviceAutoSwitchEnabled
    );
    if (deviceRule) {
      const matched = lookup(deviceRule.profileId);
      if (matched) {
        profile = matched;
        autoMatchedBy = 'device';
        autoMatchedLabel = deviceRule.deviceMatch;
      }
    }
  }

  if (!profile) {
    profile = lookup(state.activeProfileId) ?? FLAT_FALLBACK;
  }

  const filters =
    autoMatchedBy === null && state.activeFiltersOverride
      ? state.activeFiltersOverride
      : profile.filters;

  const effectiveDsp: DspSettings = autoBypassed
    ? { ...state.dsp, bypass: true }
    : state.dsp;

  const effectiveEqFilters =
    effectiveDsp.eqMode === 'graphic'
      ? graphicGainsToFilters(effectiveDsp.graphicGains)
      : filters;

  const effectivePreampDb = effectiveDsp.autoPreamp
    ? computeAutoPreampDb(effectiveEqFilters)
    : Math.min(0, profile.preamp);

  return {
    profile,
    filters,
    effectiveEqFilters,
    manualPreampDb: profile.preamp,
    effectivePreampDb,
    autoMatchedBy,
    autoMatchedLabel,
    autoBypassed,
    effectiveDsp,
  };
}
