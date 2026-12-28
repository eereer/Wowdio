import { ext } from '../shared/browser-api';
import {
  getAutoEqDbMeta,
  resolveOrFetchAutoEqProfile,
  updateAutoEQIndex,
} from '../storage/autoeq-db';
import {
  loadState,
  patchState,
  subscribeStateChanges,
  type PersistedState,
} from '../storage/storage';
import type {
  ActiveTabStatus,
  MediaSpeedPayload,
  RuntimeMessage,
  SelectProfileResponse,
  UpdateDbResponse,
} from './messages';
import { resolveProfileForTabAsync } from './profile-resolver';

const tabClipState = new Map<number, boolean>();
const tabDrmNotice = new Map<number, string>();
const attachedTabs = new Set<number>();
let lastKnownTabId: number | null = null;

function buildSpeedPayload(state: PersistedState, autoBypassed: boolean): MediaSpeedPayload {
  const tp = state.dsp.timePitch;
  const active =
    state.dsp.masterEnabled &&
    !state.dsp.bypass &&
    !autoBypassed &&
    tp.enabled &&
    (Math.abs(tp.speed - 1.0) > 0.005 || tp.tapeLink);

  return {
    active,
    speed: tp.speed,
    preservesPitch: !tp.tapeLink,
  };
}

async function resolveTargetTab(explicitTabId?: number): Promise<chrome.tabs.Tab | null> {
  if (explicitTabId !== undefined) {
    return new Promise((resolve) => {
      ext.tabs.get(explicitTabId, (tab) => {
        if (ext.runtime.lastError) resolve(null);
        else resolve(tab ?? null);
      });
    });
  }

  const activeTabs = await new Promise<chrome.tabs.Tab[]>((resolve) => {
    ext.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs ?? []));
  });
  const active = activeTabs[0];
  if (active && active.id !== undefined && !active.url?.startsWith('moz-extension://')) {
    lastKnownTabId = active.id;
    return active;
  }

  if (lastKnownTabId !== null) {
    const known = await resolveTargetTab(lastKnownTabId);
    if (known && !known.url?.startsWith('moz-extension://')) return known;
  }

  const audible = await new Promise<chrome.tabs.Tab[]>((resolve) => {
    ext.tabs.query({ audible: true }, (tabs) => resolve(tabs ?? []));
  });
  if (audible[0]?.id !== undefined) return audible[0];

  return active ?? null;
}

async function sendToTab<T = unknown>(tabId: number, message: RuntimeMessage): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      ext.tabs.sendMessage(tabId, message, (res: T) => {
        if (ext.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function pushStateToTab(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined) return false;
  const state = await loadState();
  const resolved = await resolveProfileForTabAsync(state, tab.url);

  const res = await sendToTab<{ ok: boolean; hasEngine?: boolean }>(tab.id, {
    type: 'CONTENT_APPLY_AUDIO',
    filters: resolved.filters,
    manualPreampDb: resolved.manualPreampDb,
    dsp: resolved.effectiveDsp,
    speedPayload: buildSpeedPayload(state, resolved.autoBypassed),
  });

  if (res?.ok) {
    attachedTabs.add(tab.id);
    return true;
  }
  return false;
}

async function pushStateToAllTabs(): Promise<void> {
  const tabs = await new Promise<chrome.tabs.Tab[]>((resolve) => {
    ext.tabs.query({}, (list) => resolve(list ?? []));
  });

  for (const tab of tabs) {
    if (
      tab.id !== undefined &&
      tab.url &&
      (tab.url.startsWith('http://') || tab.url.startsWith('https://'))
    ) {
      void pushStateToTab(tab);
    }
  }
}

async function buildStatus(explicitTabId?: number): Promise<ActiveTabStatus> {
  const tab = await resolveTargetTab(explicitTabId);
  const state = await loadState();
  const resolved = await resolveProfileForTabAsync(state, tab?.url);
  const tabId = tab?.id ?? null;

  return {
    tabId,
    tabTitle: tab?.title ?? 'Active Tab',
    tabUrl: tab?.url ?? '',
    captured: tabId !== null && attachedTabs.has(tabId),
    resolvedProfileId: resolved.profile.id,
    resolvedProfileName: resolved.profile.name,
    autoMatchedBy: resolved.autoMatchedBy,
    autoMatchedLabel: resolved.autoMatchedLabel,
    autoBypassed: resolved.autoBypassed,
    effectivePreampDb: resolved.effectivePreampDb,
    clipping: tabId !== null ? (tabClipState.get(tabId) ?? false) : false,
    drmNotice: tabId !== null ? tabDrmNotice.get(tabId) : undefined,
  };
}

async function handleSelectProfile(
  profileId: string,
  explicitTabId?: number
): Promise<SelectProfileResponse> {
  const current = await loadState();
  const fetched = await resolveOrFetchAutoEqProfile(profileId, current.customProfiles);

  if (!fetched.profile) {
    return {
      ok: false,
      profileId,
      error: fetched.error ?? 'Unable to load selected profile.',
    };
  }

  const profile = fetched.profile;

  await patchState((cur) => {
    const recent = [profile.id, ...cur.recentIds.filter((id) => id !== profile.id)].slice(0, 8);
    const nextDsp = { ...cur.dsp };

    if (profile.fxPreset?.timePitch) {
      nextDsp.timePitch = { ...nextDsp.timePitch, ...profile.fxPreset.timePitch };
    }
    if (profile.fxPreset?.reverb) {
      nextDsp.reverb = { ...nextDsp.reverb, ...profile.fxPreset.reverb };
    }
    if (profile.fxPreset?.nightMode) {
      nextDsp.nightMode = { ...nextDsp.nightMode, ...profile.fxPreset.nightMode };
    }
    if (profile.eqMode) {
      nextDsp.eqMode = profile.eqMode;
    }
    if (profile.graphicGains && profile.graphicGains.length === 10) {
      nextDsp.graphicGains = [...profile.graphicGains];
    } else {
      nextDsp.eqMode = 'parametric';
    }

    return {
      ...cur,
      activeProfileId: profile.id,
      activeProfileSnapshot: profile,
      activeFiltersOverride: null,
      recentIds: recent,
      dsp: nextDsp,
    };
  });

  await pushStateToAllTabs();
  const status = await buildStatus(explicitTabId);
  return {
    ok: true,
    profileId: profile.id,
    fetchedOnline: fetched.fetchedOnline,
    status,
  };
}

subscribeStateChanges(() => {
  void pushStateToAllTabs();
});

ext.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    tabDrmNotice.delete(tabId);
  }
  if (changeInfo.status === 'complete' || changeInfo.url) {
    void pushStateToTab(tab);
  }
});

ext.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
  tabClipState.delete(tabId);
  tabDrmNotice.delete(tabId);
  if (lastKnownTabId === tabId) lastKnownTabId = null;
});

ext.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  switch (message.type) {
    case 'GET_STATUS': {
      void buildStatus(message.tabId).then(sendResponse);
      return true;
    }

    case 'ENSURE_CAPTURE': {
      void (async () => {
        const tab = await resolveTargetTab(message.tabId);
        if (tab) await pushStateToTab(tab);
        sendResponse(await buildStatus(tab?.id));
      })();
      return true;
    }

    case 'STOP_CAPTURE': {
      void (async () => {
        const tab = await resolveTargetTab(message.tabId);
        if (tab) await pushStateToTab(tab);
        sendResponse(await buildStatus(tab?.id));
      })();
      return true;
    }

    case 'APPLY_STATE': {
      void (async () => {
        if (sender.tab) await pushStateToTab(sender.tab);
        else await pushStateToAllTabs();
        sendResponse(await buildStatus(message.tabId));
      })();
      return true;
    }

    case 'SELECT_PROFILE': {
      void handleSelectProfile(message.profileId, message.tabId).then(sendResponse);
      return true;
    }

    case 'SET_SPECTRUM_SUBSCRIPTION': {
      void (async () => {
        const tab = await resolveTargetTab();
        if (tab?.id !== undefined) {
          await sendToTab(tab.id, {
            type: 'CONTENT_SET_SPECTRUM',
            enabled: message.enabled,
          });
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    case 'REPORT_OUTPUT_DEVICE': {
      void patchState((cur) => {
        if (cur.lastOutputDeviceLabel === message.deviceLabel) return cur;
        return { ...cur, lastOutputDeviceLabel: message.deviceLabel };
      }).then(() => pushStateToAllTabs());
      return false;
    }

    case 'GET_DB_META': {
      void getAutoEqDbMeta().then(sendResponse);
      return true;
    }

    case 'UPDATE_AUTOEQ_DB': {
      void updateAutoEQIndex().then((res: UpdateDbResponse) => sendResponse(res));
      return true;
    }

    case 'AUDIO_CLIP_EVENT': {
      const tabId = message.tabId ?? sender.tab?.id;
      if (tabId !== undefined) {
        tabClipState.set(tabId, message.event.clipping);
      }
      return false;
    }

    case 'FIREFOX_DRM_NOTICE': {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        tabDrmNotice.set(tabId, message.notice);
      }
      return false;
    }

    default:
      return false;
  }
});
