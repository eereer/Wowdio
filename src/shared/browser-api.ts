/**
 * Minimal cross-browser WebExtension API shim supporting Chrome MV3 (`chrome`)
 * and Firefox (`browser` / `chrome`).
 */

type BrowserGlobal = typeof chrome;

const globalExt = globalThis as typeof globalThis & {
  browser?: BrowserGlobal;
  chrome?: BrowserGlobal;
};

export const ext: BrowserGlobal = (globalExt.browser ?? globalExt.chrome) as BrowserGlobal;

export function isFirefox(): boolean {
  return (
    typeof globalExt.browser !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    /firefox/i.test(navigator.userAgent)
  );
}

export async function storageGet<T extends Record<string, unknown>>(
  keys: string | string[] | null
): Promise<T> {
  return new Promise((resolve, reject) => {
    ext.storage.local.get(keys, (items) => {
      const err = ext.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(items as T);
    });
  });
}

export async function storageSet(items: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    ext.storage.local.set(items, () => {
      const err = ext.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve();
    });
  });
}

export async function sendRuntimeMessage<TResponse = unknown>(
  message: unknown
): Promise<TResponse | undefined> {
  return new Promise((resolve) => {
    try {
      ext.runtime.sendMessage(message, (response: TResponse) => {
        // Ignore "Receiving end does not exist" when background/offscreen/popup isn't open
        if (ext.runtime.lastError) {
          resolve(undefined);
          return;
        }
        resolve(response);
      });
    } catch {
      resolve(undefined);
    }
  });
}

export async function queryActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  return new Promise((resolve) => {
    ext.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (ext.runtime.lastError) {
        resolve(undefined);
        return;
      }
      resolve(tabs[0]);
    });
  });
}
