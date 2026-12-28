import {
  DEFAULT_DSP_SETTINGS,
  DEFAULT_GRAPHIC_GAINS,
  type DspSettings,
  type EqFilter,
  type EqMode,
  type EqProfile,
} from '../dsp/types';
import { ext, storageGet, storageSet } from '../shared/browser-api';

export const AUTO_BYPASS_PROFILE_ID = '__bypass__';

export interface SiteRule {
  id: string;
  /** Hostname or glob pattern e.g. "youtube.com", "meet.google.com", "*.spotify.com" */
  pattern: string;
  /** Profile ID or AUTO_BYPASS_PROFILE_ID ("__bypass__") */
  profileId: string;
  enabled: boolean;
}

export interface DeviceRule {
  id: string;
  /** Substring match against MediaDeviceInfo.label */
  deviceMatch: string;
  profileId: string;
  enabled: boolean;
}

export interface AbSlotSnapshot {
  profileId: string;
  eqMode: EqMode;
  filtersOverride: EqFilter[] | null;
  graphicGains: number[];
}

export interface PersistedState {
  activeProfileId: string;
  /** Resolved snapshot of currently active profile filters so background/content scripts apply immediately */
  activeProfileSnapshot: EqProfile | null;
  activeFiltersOverride: EqFilter[] | null;
  activeSlot: 'A' | 'B';
  slotA: AbSlotSnapshot;
  slotB: AbSlotSnapshot;
  favorites: string[];
  recentIds: string[];
  customProfiles: EqProfile[];
  dsp: DspSettings;
  siteRules: SiteRule[];
  /** Opt-in: disabled by default so no mediaDevices permission prompt triggers on install */
  deviceAutoSwitchEnabled: boolean;
  deviceRules: DeviceRule[];
  lastOutputDeviceLabel: string;
  showFftSpectrum: boolean;
}

const STORAGE_KEY = 'autoeq_studio_state_v2';

const DEFAULT_SLOT: AbSlotSnapshot = {
  profileId: 'flat',
  eqMode: 'parametric',
  filtersOverride: null,
  graphicGains: [...DEFAULT_GRAPHIC_GAINS],
};

export const DEFAULT_PERSISTED_STATE: PersistedState = {
  activeProfileId: 'flat',
  activeProfileSnapshot: null,
  activeFiltersOverride: null,
  activeSlot: 'A',
  slotA: structuredClone(DEFAULT_SLOT),
  slotB: structuredClone(DEFAULT_SLOT),
  favorites: [],
  recentIds: [],
  customProfiles: [],
  dsp: structuredClone(DEFAULT_DSP_SETTINGS),
  siteRules: [],
  deviceAutoSwitchEnabled: false,
  deviceRules: [],
  lastOutputDeviceLabel: '',
  showFftSpectrum: true,
};

function mergeDsp(raw?: Partial<DspSettings>): DspSettings {
  const base = structuredClone(DEFAULT_DSP_SETTINGS);
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    graphicGains:
      Array.isArray(raw.graphicGains) && raw.graphicGains.length === 10
        ? raw.graphicGains
        : [...base.graphicGains],
    timePitch: { ...base.timePitch, ...raw.timePitch },
    reverb: { ...base.reverb, ...raw.reverb },
    crossfeed: { ...base.crossfeed, ...raw.crossfeed },
    loudness: { ...base.loudness, ...raw.loudness },
    nightMode: { ...base.nightMode, ...raw.nightMode },
    balance: { ...base.balance, ...raw.balance },
    limiter: { ...base.limiter, ...raw.limiter },
  };
}

function mergeSlot(raw?: Partial<AbSlotSnapshot>): AbSlotSnapshot {
  return {
    profileId: typeof raw?.profileId === 'string' ? raw.profileId : 'flat',
    eqMode: raw?.eqMode === 'graphic' ? 'graphic' : 'parametric',
    filtersOverride: Array.isArray(raw?.filtersOverride) ? raw.filtersOverride : null,
    graphicGains:
      Array.isArray(raw?.graphicGains) && raw.graphicGains.length === 10
        ? raw.graphicGains
        : [...DEFAULT_GRAPHIC_GAINS],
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
    activeProfileSnapshot:
      stored.activeProfileSnapshot && typeof stored.activeProfileSnapshot === 'object'
        ? stored.activeProfileSnapshot
        : null,
    activeFiltersOverride: Array.isArray(stored.activeFiltersOverride)
      ? stored.activeFiltersOverride
      : null,
    activeSlot: stored.activeSlot === 'B' ? 'B' : 'A',
    slotA: mergeSlot(stored.slotA),
    slotB: mergeSlot(stored.slotB),
    favorites: Array.isArray(stored.favorites) ? stored.favorites : [],
    recentIds: Array.isArray(stored.recentIds) ? stored.recentIds : [],
    customProfiles: Array.isArray(stored.customProfiles) ? stored.customProfiles : [],
    dsp: mergeDsp(stored.dsp),
    siteRules: Array.isArray(stored.siteRules) ? stored.siteRules : [],
    deviceAutoSwitchEnabled: Boolean(stored.deviceAutoSwitchEnabled),
    deviceRules: Array.isArray(stored.deviceRules) ? stored.deviceRules : [],
    lastOutputDeviceLabel:
      typeof stored.lastOutputDeviceLabel === 'string' ? stored.lastOutputDeviceLabel : '',
    showFftSpectrum: stored.showFftSpectrum !== false,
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
 * Switches between A and B compare slots, saving current state to the departing slot
 * and restoring the target slot cleanly.
 */
export function switchAbSlot(state: PersistedState, targetSlot: 'A' | 'B'): PersistedState {
  if (state.activeSlot === targetSlot) return state;

  const currentSnapshot: AbSlotSnapshot = {
    profileId: state.activeProfileId,
    eqMode: state.dsp.eqMode,
    filtersOverride: state.activeFiltersOverride ? structuredClone(state.activeFiltersOverride) : null,
    graphicGains: [...state.dsp.graphicGains],
  };

  const nextSlotA = state.activeSlot === 'A' ? currentSnapshot : state.slotA;
  const nextSlotB = state.activeSlot === 'B' ? currentSnapshot : state.slotB;
  const incoming = targetSlot === 'A' ? nextSlotA : nextSlotB;

  return {
    ...state,
    activeSlot: targetSlot,
    slotA: nextSlotA,
    slotB: nextSlotB,
    activeProfileId: incoming.profileId,
    activeFiltersOverride: incoming.filtersOverride ? structuredClone(incoming.filtersOverride) : null,
    dsp: {
      ...state.dsp,
      eqMode: incoming.eqMode,
      graphicGains: [...incoming.graphicGains],
    },
  };
}

/**
 * Matches a tab URL against per-site URL rules (domain, subdomain, glob, or path).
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
 * Matches an active audio output device label against user device rules (opt-in only).
 */
export function matchDeviceRule(
  deviceLabel: string | undefined,
  rules: readonly DeviceRule[],
  enabled = true
): DeviceRule | null {
  if (!enabled || !deviceLabel) return null;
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
  version: 2;
  app: 'AutoEQ Studio';
  exportedAt: string;
  customProfiles: EqProfile[];
  favorites: string[];
  siteRules: SiteRule[];
  deviceAutoSwitchEnabled: boolean;
  deviceRules: DeviceRule[];
  dsp: DspSettings;
}

export function createExportBundle(state: PersistedState): ExportBundle {
  return {
    version: 2,
    app: 'AutoEQ Studio',
    exportedAt: new Date().toISOString(),
    customProfiles: state.customProfiles,
    favorites: state.favorites,
    siteRules: state.siteRules,
    deviceAutoSwitchEnabled: state.deviceAutoSwitchEnabled,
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
  if (typeof parsed.deviceAutoSwitchEnabled === 'boolean') {
    result.deviceAutoSwitchEnabled = parsed.deviceAutoSwitchEnabled;
  }
  if (Array.isArray(parsed.deviceRules)) result.deviceRules = parsed.deviceRules;
  if (parsed.dsp && typeof parsed.dsp === 'object') result.dsp = mergeDsp(parsed.dsp);
  return result;
}
