import { AudioEngine } from '../dsp/audio-engine';
import { DEFAULT_DSP_SETTINGS, type DspSettings, type EqFilter } from '../dsp/types';
import { ext } from '../shared/browser-api';
import { MediaSpeedController } from './media-speed-controller';
import type { RuntimeMessage } from './messages';

/**
 * Firefox combined content script:
 *  - MediaSpeedController (playbackRate + preservesPitch + Shadow DOM + MutationObserver)
 *  - AudioEngine via createMediaElementSource with click-free dry/wet bypass (never mutes playback)
 *  - Graceful CORS/DRM guard leaving native playback untouched when protected
 */

const attachedElements = new WeakSet<HTMLMediaElement>();
const skippedElements = new WeakSet<HTMLMediaElement>();
const observedRoots = new WeakSet<Node>();

const speedController = new MediaSpeedController();

let engine: AudioEngine | null = null;
let busNode: GainNode | null = null;
let currentFilters: EqFilter[] = [];
let currentManualPreampDb = 0;
let currentDsp: DspSettings = structuredClone(DEFAULT_DSP_SETTINGS);
let spectrumEnabled = false;
let spectrumTimer: ReturnType<typeof setInterval> | null = null;
let reportedDrmNotice = false;

function reportDrmNotice(notice: string): void {
  if (reportedDrmNotice) return;
  reportedDrmNotice = true;
  try {
    ext.runtime.sendMessage({
      type: 'FIREFOX_DRM_NOTICE',
      notice,
    } satisfies RuntimeMessage);
  } catch {
    // Ignore
  }
}

/**
 * Checks whether attaching createMediaElementSource would fail or output silence due to
 * EME/DRM protection (e.g., Spotify/Netflix) or cross-origin CORS restrictions on Firefox.
 */
function detectCorsOrDrmBlock(el: HTMLMediaElement): string | null {
  // 1. EME / DRM encrypted playback (Netflix, Spotify Web, Disney+, Prime Video, etc.)
  const mediaWithKeys = el as HTMLMediaElement & { mediaKeys?: unknown };
  if (mediaWithKeys.mediaKeys) {
    return 'DRM-protected audio on Firefox — native playback untouched.';
  }

  // Known DRM-only streaming domains where Web Audio capture silences EME tracks on Firefox
  const host = window.location.hostname.toLowerCase();
  if (
    host === 'open.spotify.com' ||
    host.endsWith('.netflix.com') ||
    host === 'netflix.com' ||
    host.endsWith('.disneyplus.com') ||
    host.endsWith('.max.com')
  ) {
    return 'Protected streaming audio on Firefox — native playback untouched.';
  }

  // 2. Cross-origin media URL without CORS opt-in (`crossOrigin` attribute unset)
  const src = el.currentSrc || el.src;
  if (src && !src.startsWith('blob:') && !src.startsWith('data:') && !src.startsWith('mediasource:')) {
    try {
      const parsed = new URL(src, window.location.href);
      if (parsed.origin !== window.location.origin && !el.crossOrigin) {
        return 'Cross-origin media restricted on Firefox — native playback untouched.';
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return null;
}

function ensureEngine(): AudioEngine {
  if (!engine) {
    const ctx = new AudioContext();
    busNode = ctx.createGain();
    const workletUrl =
      typeof ext?.runtime?.getURL === 'function'
        ? ext.runtime.getURL('pitch-shifter-worklet.js')
        : undefined;

    engine = new AudioEngine(ctx, {
      workletUrl,
      onClip: (event) => {
        try {
          ext.runtime.sendMessage({
            type: 'AUDIO_CLIP_EVENT',
            event,
          } satisfies RuntimeMessage);
        } catch {
          // Ignore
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
  // Always apply speed/preservesPitch controller (works even on CORS/DRM elements)
  speedController.applyToElement(el);

  if (attachedElements.has(el) || skippedElements.has(el)) return;

  // Listen for EME encryption event in case DRM attaches after element creation
  el.addEventListener(
    'encrypted',
    () => {
      if (!attachedElements.has(el)) {
        skippedElements.add(el);
        reportDrmNotice('DRM-protected audio on Firefox — native playback untouched.');
      }
    },
    { once: true, passive: true }
  );

  const blockReason = detectCorsOrDrmBlock(el);
  if (blockReason) {
    skippedElements.add(el);
    reportDrmNotice(blockReason);
    return;
  }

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
    skippedElements.add(el);
    reportDrmNotice('Audio capture blocked on this page — native playback untouched.');
  }
}

function scanTree(root: ParentNode): void {
  const mediaEls = root.querySelectorAll<HTMLMediaElement>('audio, video');
  mediaEls.forEach((el) => attachMediaElement(el));

  const all = root.querySelectorAll('*');
  all.forEach((node) => {
    if (node.shadowRoot) {
      observeRoot(node.shadowRoot);
      scanTree(node.shadowRoot);
    }
  });
}

function observeRoot(root: Node): void {
  if (observedRoots.has(root)) return;
  observedRoots.add(root);

  const target = root instanceof Document ? root.documentElement : root;
  if (!target) return;

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLMediaElement) {
          attachMediaElement(node);
        } else if (node instanceof Element) {
          if (node.shadowRoot) {
            observeRoot(node.shadowRoot);
            scanTree(node.shadowRoot);
          }
          scanTree(node);
        }
      }
    }
  });

  observer.observe(target, { childList: true, subtree: true });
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

const unlockAudio = () => {
  if (engine) {
    void engine.resume();
  }
};
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });

ext.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (message.type === 'CONTENT_PING') {
    scanTree(document);
    sendResponse({ ok: true, hasEngine: engine !== null });
    return false;
  }

  if (message.type === 'CONTENT_APPLY_AUDIO') {
    currentFilters = message.filters;
    currentManualPreampDb = message.manualPreampDb;
    currentDsp = message.dsp;
    speedController.update(message.speedPayload);
    scanTree(document);
    if (engine) {
      // Click-free dry/wet crossfade handles Master Power OFF & Bypass without ever muting playback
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

speedController.start();
observeRoot(document);
scanTree(document);

try {
  ext.runtime.sendMessage({ type: 'APPLY_STATE' } satisfies RuntimeMessage);
} catch {
  // Background may still be waking up
}
