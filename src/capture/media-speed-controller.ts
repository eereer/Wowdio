import type { MediaSpeedPayload, RuntimeMessage } from './messages';

interface MediaElementWithPitch extends HTMLMediaElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

const DEFAULT_SPEED_PAYLOAD: MediaSpeedPayload = {
  active: false,
  speed: 1.0,
  preservesPitch: true,
};

/**
 * Reusable media playbackRate & preservesPitch controller supporting
 * dynamic DOM nodes, open Shadow DOM trees, and anti-reset enforcement.
 */
export class MediaSpeedController {
  private payload: MediaSpeedPayload = { ...DEFAULT_SPEED_PAYLOAD };
  private readonly observedElements = new WeakSet<HTMLMediaElement>();
  private readonly observedRoots = new WeakSet<Node>();
  private readonly observers: MutationObserver[] = [];
  private isApplying = false;

  public start(): void {
    if (typeof document === 'undefined') return;
    this.observeRoot(document);
    this.scanAndApply(document);
  }

  public update(next: MediaSpeedPayload): void {
    this.payload = {
      active: next.active,
      speed: Math.max(0.25, Math.min(2.0, Number.isFinite(next.speed) ? next.speed : 1.0)),
      preservesPitch: next.preservesPitch,
    };
    if (typeof document !== 'undefined') {
      this.scanAndApply(document);
    }
  }

  public reset(): void {
    this.payload = { ...DEFAULT_SPEED_PAYLOAD };
    if (typeof document !== 'undefined') {
      this.scanAndApply(document);
    }
  }

  public applyToElement(el: HTMLMediaElement): void {
    this.watchElement(el);
    const media = el as MediaElementWithPitch;
    const targetRate = this.payload.active ? this.payload.speed : 1.0;
    const targetPreserve = this.payload.active ? this.payload.preservesPitch : true;

    this.isApplying = true;
    try {
      if (Math.abs(media.playbackRate - targetRate) > 0.002) {
        media.playbackRate = targetRate;
      }
      if ('preservesPitch' in media) media.preservesPitch = targetPreserve;
      if ('mozPreservesPitch' in media) media.mozPreservesPitch = targetPreserve;
      if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = targetPreserve;
    } catch {
      // Ignore read-only/detached media element errors
    } finally {
      this.isApplying = false;
    }
  }

  public scanAndApply(root: ParentNode): void {
    const mediaEls = root.querySelectorAll<HTMLMediaElement>('audio, video');
    mediaEls.forEach((el) => this.applyToElement(el));

    // Traverse open Shadow DOM roots
    const allElements = root.querySelectorAll('*');
    allElements.forEach((el) => {
      if (el.shadowRoot) {
        this.observeRoot(el.shadowRoot);
        this.scanAndApply(el.shadowRoot);
      }
    });
  }

  private watchElement(el: HTMLMediaElement): void {
    if (this.observedElements.has(el)) return;
    this.observedElements.add(el);

    const enforce = () => {
      if (this.isApplying || !this.payload.active) return;
      const targetRate = this.payload.speed;
      if (Math.abs(el.playbackRate - targetRate) > 0.002) {
        this.applyToElement(el);
      }
    };

    el.addEventListener('ratechange', enforce, { passive: true });
    el.addEventListener('loadedmetadata', enforce, { passive: true });
    el.addEventListener('play', enforce, { passive: true });
    el.addEventListener('playing', enforce, { passive: true });
  }

  private observeRoot(root: Node): void {
    if (this.observedRoots.has(root)) return;
    this.observedRoots.add(root);

    const target = root instanceof Document ? root.documentElement : root;
    if (!target) return;

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof HTMLMediaElement) {
            this.applyToElement(node);
          } else if (node instanceof Element) {
            if (node.shadowRoot) {
              this.observeRoot(node.shadowRoot);
              this.scanAndApply(node.shadowRoot);
            }
            this.scanAndApply(node);
          }
        }
      }
    });

    observer.observe(target, { childList: true, subtree: true });
    this.observers.push(observer);
  }
}

// Standalone bootstrap when injected into Chromium tabs via chrome.scripting.executeScript
const GLOBAL_KEY = '__autoeqStudioSpeedController__';
const win = globalThis as typeof globalThis & { [GLOBAL_KEY]?: MediaSpeedController };

if (
  typeof window !== 'undefined' &&
  typeof chrome !== 'undefined' &&
  chrome.runtime?.onMessage &&
  !win[GLOBAL_KEY]
) {
  const controller = new MediaSpeedController();
  win[GLOBAL_KEY] = controller;
  controller.start();

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'MEDIA_SPEED_UPDATE') {
      controller.update(message.payload);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'MEDIA_SPEED_RESET') {
      controller.reset();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
}
