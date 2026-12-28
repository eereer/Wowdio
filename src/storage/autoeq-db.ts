import bundledIndexRaw from '../data/autoeq-index.json';
import starterRaw from '../data/starter-iems.json';
import {
  AUTOEQ_INDEX_URL,
  buildParametricEqUrl,
  parseAutoEqIndexMarkdown,
} from '../data/index-parser';
import { parseAutoEqText } from '../dsp/autoeq-parser';
import { computeAutoPreampDb } from '../dsp/biquad-math';
import {
  expandCompactEntry,
  type AutoEqIndexEntry,
  type CompactAutoEqEntry,
  type EqProfile,
} from '../dsp/types';

export interface AutoEqDbMeta {
  modelCount: number;
  cachedProfileCount: number;
  lastUpdated: string | null;
}

const DB_NAME = 'autoeq_studio_db';
const DB_VERSION = 1;
const STORE_INDEX = 'index';
const STORE_PROFILES = 'profiles';
const STORE_META = 'meta';
const META_KEY = 'db_meta';

let dbPromise: Promise<IDBDatabase | null> | null = null;
let seeded = false;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_INDEX)) {
          db.createObjectStore(STORE_INDEX, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_PROFILES)) {
          db.createObjectStore(STORE_PROFILES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function txPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getBundledStarterProfiles(): EqProfile[] {
  return (starterRaw as CompactAutoEqEntry[]).map(expandCompactEntry);
}

function getBundledIndexEntries(): AutoEqIndexEntry[] {
  const byId = new Map<string, AutoEqIndexEntry>();

  for (const starter of starterRaw as CompactAutoEqEntry[]) {
    if (!starter.isUtility) {
      byId.set(starter.id, {
        id: starter.id,
        name: starter.name,
        type: starter.type,
        source: starter.source,
        path: starter.path ?? '',
      });
    }
  }

  for (const entry of bundledIndexRaw as AutoEqIndexEntry[]) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
  }

  return Array.from(byId.values());
}

/**
 * Seeds IndexedDB on first run from the bundled index and starter pack curves.
 */
export async function ensureAutoEqDbSeeded(): Promise<void> {
  if (seeded) return;
  const db = await openDb();
  if (!db) {
    seeded = true;
    return;
  }

  try {
    const readTx = db.transaction([STORE_META, STORE_PROFILES], 'readonly');
    const meta = (await txPromise(readTx.objectStore(STORE_META).get(META_KEY))) as
      | { key: string; modelCount: number; lastUpdated: string | null }
      | undefined;

    if (!meta || meta.modelCount === 0) {
      const indexEntries = getBundledIndexEntries();
      const starters = getBundledStarterProfiles();

      const writeTx = db.transaction([STORE_INDEX, STORE_PROFILES, STORE_META], 'readwrite');
      const indexStore = writeTx.objectStore(STORE_INDEX);
      const profileStore = writeTx.objectStore(STORE_PROFILES);
      const metaStore = writeTx.objectStore(STORE_META);

      for (const entry of indexEntries) {
        indexStore.put(entry);
      }
      for (const profile of starters) {
        profileStore.put(profile);
      }
      metaStore.put({
        key: META_KEY,
        modelCount: indexEntries.length,
        lastUpdated: new Date().toISOString(),
      });

      await new Promise<void>((resolve, reject) => {
        writeTx.oncomplete = () => resolve();
        writeTx.onerror = () => reject(writeTx.error);
      });
    } else {
      // Always guarantee bundled utility presets & starter curves exist in cache
      const starters = getBundledStarterProfiles();
      const writeTx = db.transaction([STORE_PROFILES], 'readwrite');
      const profileStore = writeTx.objectStore(STORE_PROFILES);
      for (const profile of starters) {
        profileStore.put(profile);
      }
      await new Promise<void>((resolve) => {
        writeTx.oncomplete = () => resolve();
        writeTx.onerror = () => resolve();
      });
    }
  } catch {
    // Fall back cleanly to bundled arrays if IDB fails
  } finally {
    seeded = true;
  }
}

export async function getAutoEqIndex(): Promise<AutoEqIndexEntry[]> {
  await ensureAutoEqDbSeeded();
  const db = await openDb();
  if (!db) return getBundledIndexEntries();

  try {
    const tx = db.transaction([STORE_INDEX], 'readonly');
    const all = (await txPromise(tx.objectStore(STORE_INDEX).getAll())) as AutoEqIndexEntry[];
    return all.length > 0 ? all : getBundledIndexEntries();
  } catch {
    return getBundledIndexEntries();
  }
}

export async function getCachedProfile(id: string): Promise<EqProfile | null> {
  await ensureAutoEqDbSeeded();

  const starterMatch = getBundledStarterProfiles().find((p) => p.id === id);
  const db = await openDb();
  if (!db) return starterMatch ?? null;

  try {
    const tx = db.transaction([STORE_PROFILES], 'readonly');
    const found = (await txPromise(tx.objectStore(STORE_PROFILES).get(id))) as
      | EqProfile
      | undefined;
    return found ?? starterMatch ?? null;
  } catch {
    return starterMatch ?? null;
  }
}

export async function cacheProfile(profile: EqProfile): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_PROFILES], 'readwrite');
    tx.objectStore(STORE_PROFILES).put(profile);
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore cache write failure
  }
}

/**
 * Resolves a profile from IndexedDB cache or starter pack; if uncached and present in
 * the AutoEq index, fetches its verified ParametricEQ.txt from GitHub, parses it,
 * caches it permanently in IndexedDB, and returns it.
 */
export async function resolveOrFetchAutoEqProfile(
  id: string,
  customProfiles: readonly EqProfile[] = []
): Promise<{ profile: EqProfile | null; fetchedOnline: boolean; error?: string }> {
  const custom = customProfiles.find((p) => p.id === id);
  if (custom) return { profile: custom, fetchedOnline: false };

  const cached = await getCachedProfile(id);
  if (cached) return { profile: cached, fetchedOnline: false };

  const index = await getAutoEqIndex();
  const entry = index.find((e) => e.id === id);
  if (!entry || !entry.path) {
    return { profile: null, fetchedOnline: false, error: 'Profile not found in AutoEQ index.' };
  }

  const url = buildParametricEqUrl(entry);
  try {
    const res = await fetch(url);
    if (!res.ok) {
      return {
        profile: null,
        fetchedOnline: false,
        error: `Could not download curve from AutoEq (HTTP ${res.status}).`,
      };
    }
    const text = await res.text();
    const parsed = parseAutoEqText(text);
    if (parsed.filters.length === 0) {
      return {
        profile: null,
        fetchedOnline: false,
        error: 'Downloaded AutoEq file contained no valid filters.',
      };
    }

    const profile: EqProfile = {
      id: entry.id,
      name: entry.name,
      type: entry.type,
      source: entry.source,
      preamp: parsed.preamp < 0 ? parsed.preamp : computeAutoPreampDb(parsed.filters),
      filters: parsed.filters,
      isBuiltin: true,
    };

    await cacheProfile(profile);
    return { profile, fetchedOnline: true };
  } catch {
    return {
      profile: null,
      fetchedOnline: false,
      error: 'Offline: unable to fetch uncached AutoEq profile from GitHub.',
    };
  }
}

export async function getAutoEqDbMeta(): Promise<AutoEqDbMeta> {
  await ensureAutoEqDbSeeded();
  const fallbackIndex = getBundledIndexEntries();
  const fallbackStarters = getBundledStarterProfiles();
  const db = await openDb();
  if (!db) {
    return {
      modelCount: fallbackIndex.length,
      cachedProfileCount: fallbackStarters.length,
      lastUpdated: null,
    };
  }

  try {
    const tx = db.transaction([STORE_META, STORE_PROFILES], 'readonly');
    const meta = (await txPromise(tx.objectStore(STORE_META).get(META_KEY))) as
      | { key: string; modelCount: number; lastUpdated: string | null }
      | undefined;
    const cachedCount = await txPromise(tx.objectStore(STORE_PROFILES).count());
    return {
      modelCount: meta?.modelCount ?? fallbackIndex.length,
      cachedProfileCount: cachedCount || fallbackStarters.length,
      lastUpdated: meta?.lastUpdated ?? null,
    };
  } catch {
    return {
      modelCount: fallbackIndex.length,
      cachedProfileCount: fallbackStarters.length,
      lastUpdated: null,
    };
  }
}

/**
 * 1-Click Live Database Updater: re-fetches jaakkopasanen/AutoEq/results/INDEX.md,
 * refreshes the IndexedDB index store, and updates modelCount & lastUpdated.
 */
export async function updateAutoEQIndex(): Promise<{
  ok: boolean;
  meta: AutoEqDbMeta;
  error?: string;
}> {
  try {
    const res = await fetch(AUTOEQ_INDEX_URL, { cache: 'no-store' });
    if (!res.ok) {
      return {
        ok: false,
        meta: await getAutoEqDbMeta(),
        error: `GitHub returned HTTP ${res.status}`,
      };
    }

    const md = await res.text();
    const freshEntries = parseAutoEqIndexMarkdown(md);
    if (freshEntries.length === 0) {
      return {
        ok: false,
        meta: await getAutoEqDbMeta(),
        error: 'Parsed zero entries from AutoEq INDEX.md.',
      };
    }

    const db = await openDb();
    const nowIso = new Date().toISOString();

    if (db) {
      const writeTx = db.transaction([STORE_INDEX, STORE_META], 'readwrite');
      const indexStore = writeTx.objectStore(STORE_INDEX);
      indexStore.clear();
      for (const entry of freshEntries) {
        indexStore.put(entry);
      }
      writeTx.objectStore(STORE_META).put({
        key: META_KEY,
        modelCount: freshEntries.length,
        lastUpdated: nowIso,
      });

      await new Promise<void>((resolve, reject) => {
        writeTx.oncomplete = () => resolve();
        writeTx.onerror = () => reject(writeTx.error);
      });
    }

    return {
      ok: true,
      meta: await getAutoEqDbMeta(),
    };
  } catch {
    return {
      ok: false,
      meta: await getAutoEqDbMeta(),
      error: 'Offline or network blocked while updating AutoEq database.',
    };
  }
}
