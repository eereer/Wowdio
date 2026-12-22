import { AudioEngine } from '../dsp/audio-engine';
import { DEFAULT_DSP_SETTINGS, type DspSettings, type EqFilter } from '../dsp/types';
import { ext } from '../shared/browser-api';
import type { RuntimeMessage } from './messages';

/**
 * Firefox audio capture adapter using MediaElementAudioSourceNode + MutationObserver.
 * Safely routes all <audio> and <video> elements on the page through a shared AudioEngine.
 */
const attachedElements = new WeakSet<HTMLMediaElement>();

let engine: AudioEngine | null = null;
let busNode: GainNode | null = null;
let currentFilters: EqFilter[] = [];
let currentManualPreampDb = 0;
let currentDsp: DspSettings = structuredClone(DEFAULT_DSP_SETTINGS);
let spectrumEnabled = false;
let spectrumTimer: ReturnType<typeof setInterval> | null = null;

function ensureEngine(): AudioEngine {
  if (!engine) {
    const ctx = new AudioContext();
    busNode = ctx.createGain();
    engine = new AudioEngine(ctx, {
      onClip: (event) => {
        try {
          ext.runtime.sendMessage({
            type: 'AUDIO_CLIP_EVENT',
            event,
          } satisfies RuntimeMessage);
        } catch {
          // Ignore if background/UI not listening
        }
      },
    });
    engine.attachSource(busNode);
    engine.setEqProfile(currentFilters, currentManualPreampDb);
    engine.updateSettings(currentDsp);
  }
  return engine;
}

function attachMediaElement(el: HTMLMediaElement): void {
  if (attachedElements.has(el)) return;

  try {
    const activeEngine = ensureEngine();
    if (!busNode) return;

    const source = activeEngine.context.createMediaElementSource(el);
    source.connect(busNode);
    attachedElements.add(el);

    const resumeHandler = () => {
      void activeEngine.resume();
    };
    el.addEventListener('play', resumeHandler, { passive: true });
    el.addEventListener('playing', resumeHandler, { passive: true });

    if (!el.paused) {
      void activeEngine.resume();
    }
  } catch {
    // Some cross-origin or already-captured media elements may reject attachment; fail gracefully
  }
}

function scanRoot(root: ParentNode): void {
  const mediaEls = root.querySelectorAll<HTMLMediaElement>('audio, video');
  mediaEls.forEach((el) => attachMediaElement(el));
}

function observeDom(): void {
  scanRoot(document);

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLMediaElement) {
          attachMediaElement(node);
        } else if (node instanceof Element) {
          scanRoot(node);
        }
      }
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }
}

function syncSpectrumTimer(): void {
  if (spectrumTimer !== null) {
    clearInterval(spectrumTimer);
    spectrumTimer = null;
  }
  if (!spectrumEnabled || !engine) return;

  spectrumTimer = setInterval(() => {
    if (!engine || engine.context.state !== 'running') return;
    const bins = Array.from(engine.getSpectrumData(96));
    try {
      ext.runtime.sendMessage({
        type: 'AUDIO_SPECTRUM_FRAME',
        bins,
      } satisfies RuntimeMessage);
    } catch {
      // Ignore
    }
  }, 33);
}

// Resume AudioContext on first user interaction if suspended
const unlockAudio = () => {
  if (engine) {
    void engine.resume();
  }
};
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });

ext.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (message.type === 'CONTENT_PING') {
    scanRoot(document);
    sendResponse({ ok: true, hasEngine: engine !== null });
    return false;
  }

  if (message.type === 'CONTENT_APPLY_AUDIO') {
    currentFilters = message.filters;
    currentManualPreampDb = message.manualPreampDb;
    currentDsp = message.dsp;
    scanRoot(document);
    if (engine) {
      engine.setEqProfile(currentFilters, currentManualPreampDb);
      engine.updateSettings(currentDsp);
      void engine.resume();
    }
    sendResponse({ ok: true, hasEngine: engine !== null });
    return false;
  }

  if (message.type === 'CONTENT_SET_SPECTRUM') {
    spectrumEnabled = message.enabled;
    syncSpectrumTimer();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

observeDom();

// Request current EQ & DSP state from background once injected
try {
  ext.runtime.sendMessage({ type: 'APPLY_STATE' } satisfies RuntimeMessage);
} catch {
  // Background may not be ready yet
}
