import { AudioEngine } from '../dsp/audio-engine';
import type { DspSettings, EqFilter } from '../dsp/types';
import type { RuntimeMessage } from './messages';

interface CapturedTabEntry {
  tabId: number;
  stream: MediaStream;
  engine: AudioEngine;
}

const capturedTabs = new Map<number, CapturedTabEntry>();
let spectrumEnabled = false;
let spectrumTabId: number | null = null;
let spectrumTimer: ReturnType<typeof setInterval> | null = null;

async function startTabCapture(
  tabId: number,
  streamId: string,
  filters: EqFilter[],
  manualPreampDb: number,
  dsp: DspSettings
): Promise<{ ok: boolean; error?: string }> {
  await stopTabCapture(tabId);

  try {
    const constraints = {
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    } as unknown as MediaStreamConstraints;

    const stream = await navigator.mediaDevices.getUserMedia(constraints);

    const engine = new AudioEngine(undefined, {
      workletUrl: chrome.runtime.getURL('pitch-shifter-worklet.js'),
      onClip: (event) => {
        chrome.runtime
          .sendMessage({
            type: 'AUDIO_CLIP_EVENT',
            tabId,
            event,
          } satisfies RuntimeMessage)
          .catch(() => {});
      },
    });

    engine.attachMediaStream(stream);
    engine.setEqProfile(filters, manualPreampDb);
    engine.updateSettings(dsp);
    await engine.resume();

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        void stopTabCapture(tabId);
        chrome.runtime
          .sendMessage({
            type: 'AUDIO_CAPTURE_ENDED',
            tabId,
          } satisfies RuntimeMessage)
          .catch(() => {});
      });
    }

    capturedTabs.set(tabId, { tabId, stream, engine });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

function updateTabAudio(
  tabId: number,
  filters: EqFilter[],
  manualPreampDb: number,
  dsp: DspSettings
): void {
  const entry = capturedTabs.get(tabId);
  if (!entry) return;
  entry.engine.setEqProfile(filters, manualPreampDb);
  entry.engine.updateSettings(dsp);
  void entry.engine.resume();
}

async function stopTabCapture(tabId: number): Promise<void> {
  const entry = capturedTabs.get(tabId);
  if (!entry) return;
  capturedTabs.delete(tabId);

  // Cleanly stop every MediaStreamTrack and close AudioContext
  for (const track of entry.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore
    }
  }
  await entry.engine.dispose(true);
}

function syncSpectrumTimer(): void {
  if (spectrumTimer !== null) {
    clearInterval(spectrumTimer);
    spectrumTimer = null;
  }
  if (!spectrumEnabled) return;

  spectrumTimer = setInterval(() => {
    const entry =
      (spectrumTabId !== null ? capturedTabs.get(spectrumTabId) : undefined) ??
      capturedTabs.values().next().value;
    if (!entry) return;

    const bins = Array.from(entry.engine.getSpectrumData(96));
    chrome.runtime
      .sendMessage({
        type: 'AUDIO_SPECTRUM_FRAME',
        tabId: entry.tabId,
        bins,
      } satisfies RuntimeMessage)
      .catch(() => {});
  }, 33);
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (message.type === 'OFFSCREEN_START_TAB') {
    void startTabCapture(
      message.tabId,
      message.streamId,
      message.filters,
      message.manualPreampDb,
      message.dsp
    ).then(sendResponse);
    return true;
  }

  if (message.type === 'OFFSCREEN_UPDATE_TAB') {
    updateTabAudio(message.tabId, message.filters, message.manualPreampDb, message.dsp);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OFFSCREEN_STOP_TAB') {
    void stopTabCapture(message.tabId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'OFFSCREEN_SET_SPECTRUM') {
    spectrumEnabled = message.enabled;
    spectrumTabId = message.tabId;
    syncSpectrumTimer();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
