import {
  DEFAULT_DSP_SETTINGS,
  type DspSettings,
  type EqFilter,
  type EqProfile,
} from '../dsp/types';
import { ext, storageGet, storageSet } from '../shared/browser-api';

export interface SiteRule {
  id: string;
  /** Hostname or glob pattern e.g. "youtube.com", "*.spotify.com", "open.spotify.com" */
  pattern: string;
  profileId: string;
  enabled: boolean;
}

export interface DeviceRule {
  id: string;
  /** Substring or exact match against MediaDeviceInfo.label (e.g. "AirPods Pro", "USB DAC") */
  deviceMatch: string;
  profileId: string;
  enabled: boolean;
}

export interface PersistedState {
  activeProfileId: string;
  /** Optional unsaved/live tweaked filters overriding the active profile */
  activeFiltersOverride: EqFilter[] | null;
  favorites: string[];
  recentIds: string[];
  customProfiles: EqProfile[];
  dsp: DspSettings;
  siteRules: SiteRule[];
  deviceRules: DeviceRule[];
  lastOutputDeviceLabel: string;
}

const STORAGE_KEY = 'wowdio_state_v1';

export const DEFAULT_PERSISTED_STATE: PersistedState = {
  activeProfileId: 'flat',
  activeFiltersOverride: null,
  favorites: [],
  recentIds: [],
  customProfiles: [],
  dsp: structuredClone(DEFAULT_DSP_SETTINGS),
  siteRules: [],
  deviceRules: [],
  lastOutputDeviceLabel: '',
};

function mergeDsp(raw?: Partial<DspSettings>): DspSettings {
  const base = structuredClone(DEFAULT_DSP_SETTINGS);
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    crossfeed: { ...base.crossfeed, ...raw.crossfeed },
    loudness: { ...base.loudness, ...raw.loudness },
    nightMode: { ...base.nightMode, ...raw.nightMode },
    balance: { ...base.balance, ...raw.balance },
    limiter: { ...base.limiter, ...raw.limiter },
  };
}

export async function loadState(): Promise<PersistedState> {
  const data = await storageGet<Record<string, unknown>>(STORAGE_KEY);
  const stored = data[STORAGE_KEY] as Partial<PersistedState> | undefined;
  if (!stored || typeof stored !== 'object') {
    return structuredClone(DEFAULT_PERSISTED_STATE);
  }
  return {
    activeProfileId:
      typeof stored.activeProfileId === 'string' ? stored.activeProfileId : 'flat',
    activeFiltersOverride: Array.isArray(stored.activeFiltersOverride)
      ? stored.activeFiltersOverride
      : null,
    favorites: Array.isArray(stored.favorites) ? stored.favorites : [],
    recentIds: Array.isArray(stored.recentIds) ? stored.recentIds : [],
    customProfiles: Array.isArray(stored.customProfiles) ? stored.customProfiles : [],
    dsp: mergeDsp(stored.dsp),
    siteRules: Array.isArray(stored.siteRules) ? stored.siteRules : [],
    deviceRules: Array.isArray(stored.deviceRules) ? stored.deviceRules : [],
    lastOutputDeviceLabel:
      typeof stored.lastOutputDeviceLabel === 'string' ? stored.lastOutputDeviceLabel : '',
  };
}

export async function saveState(state: PersistedState): Promise<void> {
  await storageSet({ [STORAGE_KEY]: state });
}

export async function patchState(
  updater: (current: PersistedState) => PersistedState
): Promise<PersistedState> {
  const current = await loadState();
  const next = updater(current);
  await saveState(next);
  return next;
}

export function subscribeStateChanges(callback: (state: PersistedState) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => {
    if (areaName !== 'local') return;
    if (changes[STORAGE_KEY]) {
      void loadState().then(callback);
    }
  };
  ext.storage.onChanged.addListener(listener);
  return () => ext.storage.onChanged.removeListener(listener);
}

/**
 * Matches a tab URL against per-site URL rules (supports bare domain "youtube.com",
 * subdomain match, wildcard "*.spotify.com", or path substring "youtube.com/watch").
 */
export function matchSiteRule(url: string | undefined, rules: readonly SiteRule[]): SiteRule | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const hostAndPath = `${host}${parsed.pathname}`.toLowerCase();

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const raw = rule.pattern.trim().toLowerCase().replace(/^https?:\/\//, '');
    if (!raw) continue;

    if (raw.includes('*')) {
      const escaped = raw
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*');
      const rx = new RegExp(`^${escaped}$`, 'i');
      if (rx.test(host) || rx.test(hostAndPath)) {
        return rule;
      }
      continue;
    }

    if (raw.includes('/')) {
      if (hostAndPath.startsWith(raw) || hostAndPath.includes(raw)) {
        return rule;
      }
    } else if (host === raw || host.endsWith(`.${raw}`)) {
      return rule;
    }
  }

  return null;
}

/**
 * Matches an active audio output device label against user device rules.
 */
export function matchDeviceRule(
  deviceLabel: string | undefined,
  rules: readonly DeviceRule[]
): DeviceRule | null {
  if (!deviceLabel) return null;
  const lower = deviceLabel.trim().toLowerCase();
  if (!lower) return null;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const matchStr = rule.deviceMatch.trim().toLowerCase();
    if (!matchStr) continue;
    if (lower.includes(matchStr)) {
      return rule;
    }
  }
  return null;
}

export interface ExportBundle {
  version: 1;
  exportedAt: string;
  customProfiles: EqProfile[];
  favorites: string[];
  siteRules: SiteRule[];
  deviceRules: DeviceRule[];
  dsp: DspSettings;
}

export function createExportBundle(state: PersistedState): ExportBundle {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    customProfiles: state.customProfiles,
    favorites: state.favorites,
    siteRules: state.siteRules,
    deviceRules: state.deviceRules,
    dsp: state.dsp,
  };
}

export function parseExportBundle(jsonText: string): Partial<PersistedState> {
  const parsed = JSON.parse(jsonText) as Partial<ExportBundle>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid JSON backup format.');
  }
  const result: Partial<PersistedState> = {};
  if (Array.isArray(parsed.customProfiles)) result.customProfiles = parsed.customProfiles;
  if (Array.isArray(parsed.favorites)) result.favorites = parsed.favorites;
  if (Array.isArray(parsed.siteRules)) result.siteRules = parsed.siteRules;
  if (Array.isArray(parsed.deviceRules)) result.deviceRules = parsed.deviceRules;
  if (parsed.dsp && typeof parsed.dsp === 'object') result.dsp = mergeDsp(parsed.dsp);
  return result;
}
