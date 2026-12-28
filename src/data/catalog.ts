import starterRaw from './starter-iems.json';
import bundledIndexRaw from './autoeq-index.json';
import {
  expandCompactEntry,
  type AutoEqIndexEntry,
  type CompactAutoEqEntry,
  type DeviceCategory,
  type EqProfile,
} from '../dsp/types';

export interface CatalogItem {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  isCustom?: boolean;
  isUtility?: boolean;
  isStarter?: boolean;
  path?: string;
}

let cachedStarters: EqProfile[] | null = null;

export function getStarterProfiles(): EqProfile[] {
  if (!cachedStarters) {
    cachedStarters = (starterRaw as CompactAutoEqEntry[]).map(expandCompactEntry);
  }
  return cachedStarters;
}

export function findStarterOrCustomProfile(
  id: string,
  customProfiles: readonly EqProfile[]
): EqProfile | undefined {
  const custom = customProfiles.find((p) => p.id === id);
  if (custom) return custom;
  return getStarterProfiles().find((p) => p.id === id);
}

/**
 * Merges custom profiles, starter/utility presets, and AutoEQ directory entries
 * into a deduplicated searchable catalog.
 */
export function buildCatalog(
  customProfiles: readonly EqProfile[],
  indexEntries?: readonly AutoEqIndexEntry[]
): CatalogItem[] {
  const byId = new Map<string, CatalogItem>();

  for (const p of customProfiles) {
    byId.set(p.id, {
      id: p.id,
      name: p.name,
      type: p.type,
      source: p.source,
      isCustom: true,
    });
  }

  for (const s of starterRaw as CompactAutoEqEntry[]) {
    if (!byId.has(s.id)) {
      byId.set(s.id, {
        id: s.id,
        name: s.name,
        type: s.type,
        source: s.source,
        isUtility: s.isUtility,
        isStarter: true,
        path: s.path,
      });
    }
  }

  const directory = indexEntries ?? (bundledIndexRaw as AutoEqIndexEntry[]);
  for (const e of directory) {
    if (!byId.has(e.id)) {
      byId.set(e.id, {
        id: e.id,
        name: e.name,
        type: e.type,
        source: e.source,
        path: e.path,
      });
    }
  }

  return Array.from(byId.values());
}

/**
 * Fast fuzzy scorer optimized for headphone/IEM names ("chu 2", "zero red", "hd650", "xm5").
 */
export function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const target = candidate.toLowerCase();
  if (target === q) return 1000;
  if (target.startsWith(q)) return 820;

  const directIdx = target.indexOf(q);
  if (directIdx !== -1) {
    const boundary = directIdx === 0 || /[\s\-_(:]/.test(target[directIdx - 1] ?? '');
    return boundary ? 660 - directIdx : 510 - directIdx;
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    let tokenScore = 0;
    for (const tok of tokens) {
      const idx = target.indexOf(tok);
      if (idx === -1) {
        tokenScore = 0;
        break;
      }
      tokenScore += 180 - Math.min(idx, 120);
    }
    if (tokenScore > 0) return tokenScore;
  }

  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let ti = 0; ti < target.length && qi < q.length; ti++) {
    if (target[ti] === q[qi]) {
      qi++;
      consecutive++;
      const atBoundary = ti === 0 || /[\s\-_(:]/.test(target[ti - 1] ?? '');
      score += 8 + consecutive * 6 + (atBoundary ? 12 : 0);
    } else {
      consecutive = 0;
    }
  }

  return qi === q.length ? score : 0;
}

export interface SearchCatalogOptions {
  query?: string;
  category?: DeviceCategory | 'all';
  favorites: readonly string[];
  recentIds: readonly string[];
  customProfiles: readonly EqProfile[];
  indexEntries?: readonly AutoEqIndexEntry[];
  limit?: number;
}

export interface RankedCatalogItem {
  item: CatalogItem;
  isFavorite: boolean;
  isRecent: boolean;
  score: number;
}

/**
 * Searches the AutoEQ catalog with Pinned Favorites always first, then Recents,
 * then Starter/Utility presets and fuzzy relevance matches.
 */
export function searchCatalog(options: SearchCatalogOptions): RankedCatalogItem[] {
  const {
    query = '',
    category = 'all',
    favorites,
    recentIds,
    customProfiles,
    indexEntries,
    limit = 60,
  } = options;

  const favSet = new Set(favorites);
  const recentOrder = new Map(recentIds.map((id, idx) => [id, idx]));
  const all = buildCatalog(customProfiles, indexEntries);
  const trimmed = query.trim();

  const ranked: RankedCatalogItem[] = [];

  for (const item of all) {
    if (category !== 'all' && item.type !== category) continue;

    const isFavorite = favSet.has(item.id);
    const isRecent = recentOrder.has(item.id);

    let score = 1;
    if (trimmed) {
      const nameScore = fuzzyScore(trimmed, item.name);
      const sourceScore = fuzzyScore(trimmed, item.source) * 0.4;
      const typeScore = fuzzyScore(trimmed, item.type) * 0.25;
      score = Math.max(nameScore, sourceScore, typeScore);
      if (score <= 0) continue;
    }

    ranked.push({ item, isFavorite, isRecent, score });
  }

  ranked.sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;

    if (!trimmed) {
      if (a.item.id === 'flat' && !a.isFavorite) return -1;
      if (b.item.id === 'flat' && !b.isFavorite) return 1;
      if (a.isRecent !== b.isRecent) return a.isRecent ? -1 : 1;
      if (a.isRecent && b.isRecent) {
        return (recentOrder.get(a.item.id) ?? 999) - (recentOrder.get(b.item.id) ?? 999);
      }
      if (!!a.item.isCustom !== !!b.item.isCustom) return a.item.isCustom ? -1 : 1;
      if (!!a.item.isStarter !== !!b.item.isStarter) return a.item.isStarter ? -1 : 1;
      return a.item.name.localeCompare(b.item.name);
    }

    if (b.score !== a.score) return b.score - a.score;
    return a.item.name.localeCompare(b.item.name);
  });

  return ranked.slice(0, limit);
}
