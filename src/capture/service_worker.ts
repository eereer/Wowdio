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

const capturedTabs = new Set<number>();
const speedInjectedTabs = new Set<number>();
const tabClipState = new Map<number, boolean>();
let lastKnownTabId: number | null = null;
let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');

  if ('getContexts' in chrome.runtime) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    if (contexts.length > 0) return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: [
        chrome.offscreen.Reason.USER_MEDIA,
        chrome.offscreen.Reason.AUDIO_PLAYBACK,
      ],
      justification: 'Real-time Web Audio API EQ, pitch shifting, reverb, and DSP processing.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
}

function isCapturableUrl(url?: string): boolean {
  if (!url) return false;
  return (
    !url.startsWith('chrome://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('edge://') &&
    !url.startsWith('brave://') &&
    !url.startsWith('vivaldi://') &&
    !url.startsWith('about:') &&
    !url.startsWith('devtools://')
  );
}

async function resolveTargetTab(explicitTabId?: number): Promise<chrome.tabs.Tab | null> {
  if (explicitTabId !== undefined) {
    try {
      return await chrome.tabs.get(explicitTabId);
    } catch {
      return null;
    }
  }

  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && active.id !== undefined && !active.url?.startsWith('chrome-extension://')) {
    lastKnownTabId = active.id;
    return active;
  }

  if (lastKnownTabId !== null) {
    try {
      const tab = await chrome.tabs.get(lastKnownTabId);
      if (tab && !tab.url?.startsWith('chrome-extension://')) return tab;
    } catch {
      lastKnownTabId = null;
    }
  }

  const firstCaptured = capturedTabs.values().next().value;
  if (firstCaptured !== undefined) {
    try {
      return await chrome.tabs.get(firstCaptured);
    } catch {
      capturedTabs.delete(firstCaptured);
    }
  }

  const audible = await chrome.tabs.query({ audible: true });
  if (audible[0]?.id !== undefined) return audible[0];

  return active ?? null;
}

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

async function syncSpeedControllerToTab(
  tabId: number,
  payload: MediaSpeedPayload,
  allowInject: boolean
): Promise<void> {
  if (!speedInjectedTabs.has(tabId)) {
    if (!allowInject || !payload.active) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['media-speed-controller.js'],
      });
      speedInjectedTabs.add(tabId);
    } catch {
      return;
    }
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: payload.active ? 'MEDIA_SPEED_UPDATE' : 'MEDIA_SPEED_RESET',
      payload,
    } satisfies RuntimeMessage);
  } catch {
    speedInjectedTabs.delete(tabId);
  }
}

async function startCaptureForTab(tab: chrome.tabs.Tab): Promise<{ ok: boolean; error?: string }> {
  if (tab.id === undefined) return { ok: false, error: 'No active tab.' };
  if (tab.url && !isCapturableUrl(tab.url)) {
    return { ok: false, error: 'Browser internal pages cannot be captured.' };
  }

  const state = await loadState();
  if (!state.dsp.masterEnabled) {
    return { ok: true };
  }

  if (capturedTabs.has(tab.id)) {
    await pushStateToTab(tab, true);
    return { ok: true };
  }

  try {
    await ensureOffscreenDocument();
    const streamId = await new Promise<string>((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message ?? 'Failed to capture tab audio.'));
        } else {
          resolve(id);
        }
      });
    });

    const resolved = await resolveProfileForTabAsync(state, tab.url);

    const response = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_START_TAB',
      tabId: tab.id,
      streamId,
      filters: resolved.filters,
      manualPreampDb: resolved.manualPreampDb,
      dsp: resolved.effectiveDsp,
    } satisfies RuntimeMessage)) as { ok: boolean; error?: string } | undefined;

    if (!response?.ok) {
      return { ok: false, error: response?.error ?? 'Offscreen audio engine failed to start.' };
    }

    capturedTabs.add(tab.id);
    lastKnownTabId = tab.id;

    // Inject & sync page speed controller so video and audio stay synced
    await syncSpeedControllerToTab(tab.id, buildSpeedPayload(state, resolved.autoBypassed), true);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

async function stopCaptureForTab(tabId: number): Promise<void> {
  if (speedInjectedTabs.has(tabId)) {
    try {
      await chrome.tabs.sendMessage(tabId, {
        type: 'MEDIA_SPEED_RESET',
      } satisfies RuntimeMessage);
    } catch {
      // Tab may already be closed
    }
    speedInjectedTabs.delete(tabId);
  }

  if (!capturedTabs.has(tabId)) return;
  capturedTabs.delete(tabId);
  tabClipState.delete(tabId);

  try {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_STOP_TAB',
      tabId,
    } satisfies RuntimeMessage);
  } catch {
    // Offscreen may already be closed
  }
}

async function stopAllCaptures(): Promise<void> {
  for (const tabId of Array.from(capturedTabs)) {
    await stopCaptureForTab(tabId);
  }
}

async function pushStateToTab(tab: chrome.tabs.Tab, allowSpeedInject = true): Promise<void> {
  if (tab.id === undefined) return;
  const state = await loadState();

  // Cleanly tear down streams, reset playbackRate, and close AudioContext when Master Power is disabled
  if (!state.dsp.masterEnabled) {
    await stopCaptureForTab(tab.id);
    return;
  }

  if (!capturedTabs.has(tab.id)) return;

  const resolved = await resolveProfileForTabAsync(state, tab.url);

  try {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_UPDATE_TAB',
      tabId: tab.id,
      filters: resolved.filters,
      manualPreampDb: resolved.manualPreampDb,
      dsp: resolved.effectiveDsp,
    } satisfies RuntimeMessage);
  } catch {
    // Ignore if offscreen closed
  }

  await syncSpeedControllerToTab(
    tab.id,
    buildSpeedPayload(state, resolved.autoBypassed),
    allowSpeedInject
  );
}

async function pushStateToAllCapturedTabs(): Promise<void> {
  const state = await loadState();
  if (!state.dsp.masterEnabled) {
    await stopAllCaptures();
    return;
  }
  for (const tabId of Array.from(capturedTabs)) {
    try {
      const tab = await chrome.tabs.get(tabId);
      await pushStateToTab(tab, true);
    } catch {
      await stopCaptureForTab(tabId);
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
    captured: tabId !== null && capturedTabs.has(tabId),
    resolvedProfileId: resolved.profile.id,
    resolvedProfileName: resolved.profile.name,
    autoMatchedBy: resolved.autoMatchedBy,
    autoMatchedLabel: resolved.autoMatchedLabel,
    autoBypassed: resolved.autoBypassed,
    effectivePreampDb: resolved.effectivePreampDb,
    clipping: tabId !== null ? (tabClipState.get(tabId) ?? false) : false,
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

    // Apply utility FX preset hints (e.g., Slowed + Reverb or Late-Night Cinema)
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

  await pushStateToAllCapturedTabs();
  const status = await buildStatus(explicitTabId);
  return {
    ok: true,
    profileId: profile.id,
    fetchedOnline: fetched.fetchedOnline,
    status,
  };
}

subscribeStateChanges(() => {
  void pushStateToAllCapturedTabs();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (capturedTabs.has(tabId) && (changeInfo.url || changeInfo.status === 'complete')) {
    void pushStateToTab(tab, true);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void stopCaptureForTab(tabId);
  if (lastKnownTabId === tabId) lastKnownTabId = null;
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  switch (message.type) {
    case 'GET_STATUS': {
      void buildStatus(message.tabId).then(sendResponse);
      return true;
    }

    case 'ENSURE_CAPTURE': {
      void (async () => {
        const tab = await resolveTargetTab(message.tabId);
        if (!tab) {
          sendResponse(await buildStatus(message.tabId));
          return;
        }
        const res = await startCaptureForTab(tab);
        const status = await buildStatus(tab.id);
        if (!res.ok) status.error = res.error;
        sendResponse(status);
      })();
      return true;
    }

    case 'STOP_CAPTURE': {
      void (async () => {
        const tab = await resolveTargetTab(message.tabId);
        if (tab?.id !== undefined) {
          await stopCaptureForTab(tab.id);
        }
        sendResponse(await buildStatus(tab?.id));
      })();
      return true;
    }

    case 'APPLY_STATE': {
      void pushStateToAllCapturedTabs().then(async () => {
        sendResponse(await buildStatus(message.tabId));
      });
      return true;
    }

    case 'SELECT_PROFILE': {
      void handleSelectProfile(message.profileId, message.tabId).then(sendResponse);
      return true;
    }

    case 'SET_SPECTRUM_SUBSCRIPTION': {
      void (async () => {
        const tab = await resolveTargetTab();
        if (capturedTabs.size > 0) {
          try {
            await chrome.runtime.sendMessage({
              type: 'OFFSCREEN_SET_SPECTRUM',
              enabled: message.enabled,
              tabId: tab?.id ?? null,
            } satisfies RuntimeMessage);
          } catch {
            // Offscreen may not be open
          }
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    case 'REPORT_OUTPUT_DEVICE': {
      void patchState((cur) => {
        if (cur.lastOutputDeviceLabel === message.deviceLabel) return cur;
        return { ...cur, lastOutputDeviceLabel: message.deviceLabel };
      }).then(() => pushStateToAllCapturedTabs());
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
      if (message.tabId !== undefined) {
        tabClipState.set(message.tabId, message.event.clipping);
      }
      return false;
    }

    case 'AUDIO_CAPTURE_ENDED': {
      capturedTabs.delete(message.tabId);
      speedInjectedTabs.delete(message.tabId);
      tabClipState.delete(message.tabId);
      return false;
    }

    default:
      return false;
  }
});
