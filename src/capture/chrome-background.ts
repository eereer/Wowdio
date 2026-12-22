import { loadState, patchState, subscribeStateChanges } from '../storage/storage';
import type { ActiveTabStatus, RuntimeMessage } from './messages';
import { resolveProfileForTab } from './profile-resolver';

const capturedTabs = new Set<number>();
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
      justification: 'Real-time Web Audio API parametric EQ and DSP processing for captured tab audio.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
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

  // If the user is currently focused on the Options/Editor tab, target the most recently captured or audible tab
  if (lastKnownTabId !== null) {
    try {
      const tab = await chrome.tabs.get(lastKnownTabId);
      if (tab && !tab.url?.startsWith('chrome-extension://')) return tab;
    } catch {
      lastKnownTabId = null;
    }
  }

  const audible = await chrome.tabs.query({ audible: true });
  if (audible[0]?.id !== undefined) {
    return audible[0];
  }

  const firstCapturedId = capturedTabs.values().next().value;
  if (firstCapturedId !== undefined) {
    try {
      return await chrome.tabs.get(firstCapturedId);
    } catch {
      capturedTabs.delete(firstCapturedId);
    }
  }

  return active ?? null;
}

function isCapturableUrl(url?: string): boolean {
  if (!url) return false;
  return (
    !url.startsWith('chrome://') &&
    !url.startsWith('chrome-extension://') &&
    !url.startsWith('edge://') &&
    !url.startsWith('about:') &&
    !url.startsWith('devtools://')
  );
}

async function startCaptureForTab(tab: chrome.tabs.Tab): Promise<{ ok: boolean; error?: string }> {
  if (tab.id === undefined) return { ok: false, error: 'No active tab.' };
  if (!isCapturableUrl(tab.url)) {
    return { ok: false, error: 'Cannot capture browser internal pages.' };
  }

  if (capturedTabs.has(tab.id)) {
    await pushStateToTab(tab);
    return { ok: true };
  }

  try {
    await ensureOffscreenDocument();
    const streamId = await new Promise<string>((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message ?? 'Failed to obtain tab stream ID.'));
        } else {
          resolve(id);
        }
      });
    });

    const state = await loadState();
    const resolved = resolveProfileForTab(state, tab.url);

    const response = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_START_TAB',
      tabId: tab.id,
      streamId,
      filters: resolved.filters,
      manualPreampDb: resolved.manualPreampDb,
      dsp: state.dsp,
    } satisfies RuntimeMessage)) as { ok: boolean; error?: string } | undefined;

    if (!response?.ok) {
      return { ok: false, error: response?.error ?? 'Offscreen audio engine failed to start.' };
    }

    capturedTabs.add(tab.id);
    lastKnownTabId = tab.id;
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

async function stopCaptureForTab(tabId: number): Promise<void> {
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

async function pushStateToTab(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined || !capturedTabs.has(tab.id)) return;
  const state = await loadState();
  const resolved = resolveProfileForTab(state, tab.url);
  try {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_UPDATE_TAB',
      tabId: tab.id,
      filters: resolved.filters,
      manualPreampDb: resolved.manualPreampDb,
      dsp: state.dsp,
    } satisfies RuntimeMessage);
  } catch {
    // Ignore if offscreen closed
  }
}

async function pushStateToAllCapturedTabs(): Promise<void> {
  for (const tabId of Array.from(capturedTabs)) {
    try {
      const tab = await chrome.tabs.get(tabId);
      await pushStateToTab(tab);
    } catch {
      capturedTabs.delete(tabId);
    }
  }
}

async function buildStatus(explicitTabId?: number): Promise<ActiveTabStatus> {
  const tab = await resolveTargetTab(explicitTabId);
  const state = await loadState();
  const resolved = resolveProfileForTab(state, tab?.url);
  const tabId = tab?.id ?? null;

  return {
    tabId,
    tabTitle: tab?.title ?? 'No active tab',
    tabUrl: tab?.url ?? '',
    captured: tabId !== null && capturedTabs.has(tabId),
    resolvedProfileId: resolved.profile.id,
    autoMatchedBy: resolved.autoMatchedBy,
    autoMatchedLabel: resolved.autoMatchedLabel,
    effectivePreampDb: resolved.effectivePreampDb,
    clipping: tabId !== null ? (tabClipState.get(tabId) ?? false) : false,
  };
}

// Automatically re-apply settings whenever storage changes from Popup or Editor
subscribeStateChanges(() => {
  void pushStateToAllCapturedTabs();
});

// Re-evaluate per-site URL rules when a captured tab navigates
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (capturedTabs.has(tabId) && changeInfo.url) {
    void pushStateToTab(tab);
  }
});

// Clean up when a captured tab closes
chrome.tabs.onRemoved.addListener((tabId) => {
  if (capturedTabs.has(tabId)) {
    void stopCaptureForTab(tabId);
  }
  if (lastKnownTabId === tabId) {
    lastKnownTabId = null;
  }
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
        const result = await startCaptureForTab(tab);
        const status = await buildStatus(tab.id);
        if (!result.ok) status.error = result.error;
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
            // Offscreen might not exist yet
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

    case 'AUDIO_CLIP_EVENT': {
      if (message.tabId !== undefined) {
        tabClipState.set(message.tabId, message.event.clipping);
      }
      return false;
    }

    case 'AUDIO_CAPTURE_ENDED': {
      capturedTabs.delete(message.tabId);
      tabClipState.delete(message.tabId);
      return false;
    }

    default:
      return false;
  }
});
