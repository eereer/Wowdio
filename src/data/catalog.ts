import starterRaw from './starter-iems.json';
import autoeqDbRaw from './autoeq-db.json';
import {
  expandCompactEntry,
  type CompactAutoEqEntry,
  type DeviceCategory,
  type EqProfile,
} from '../dsp/types';

const BUILTIN_UTILITY_PROFILES: EqProfile[] = [
  {
    id: 'vocal-boost',
    name: 'Vocal Boost',
    type: 'iem',
    source: 'Built-in',
    preamp: -3.2,
    isBuiltin: true,
    filters: [
      { id: 'vb-1', enabled: true, type: 'lowshelf', frequency: 110, gain: -2.0, q: 0.71 },
      { id: 'vb-2', enabled: true, type: 'peaking', frequency: 2400, gain: 3.1, q: 1.0 },
      { id: 'vb-3', enabled: true, type: 'peaking', frequency: 4500, gain: 1.4, q: 1.6 },
    ],
  },
];

let cachedBuiltins: EqProfile[] | null = null;

/**
 * Returns the full merged catalog of built-in profiles (starter pack + full AutoEq DB),
 * deduplicated by ID with starter pack display names taking precedence.
 */
export function getBuiltinProfiles(): EqProfile[] {
  if (cachedBuiltins) return cachedBuiltins;

  const byId = new Map<string, EqProfile>();

  for (const entry of starterRaw as CompactAutoEqEntry[]) {
    byId.set(entry.id, expandCompactEntry(entry));
  }

  for (const util of BUILTIN_UTILITY_PROFILES) {
    if (!byId.has(util.id)) {
      byId.set(util.id, util);
    }
  }

  for (const entry of autoeqDbRaw as CompactAutoEqEntry[]) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, expandCompactEntry(entry));
    }
  }

  cachedBuiltins = Array.from(byId.values());
  return cachedBuiltins;
}

export function getAllProfiles(customProfiles: readonly EqProfile[]): EqProfile[] {
  const map = new Map<string, EqProfile>();
  for (const p of customProfiles) {
    map.set(p.id, { ...p, isCustom: true });
  }
  for (const p of getBuiltinProfiles()) {
    if (!map.has(p.id)) {
      map.set(p.id, p);
    }
  }
  return Array.from(map.values());
}

export function findProfileById(
  id: string,
  customProfiles: readonly EqProfile[]
): EqProfile | undefined {
  const custom = customProfiles.find((p) => p.id === id);
  if (custom) return custom;
  return getBuiltinProfiles().find((p) => p.id === id);
}

/**
 * Fast fuzzy scorer optimized for headphone/IEM names (e.g. "mndrp chu", "zero red", "ie200").
 * Returns a positive score on match or 0 if not matched.
 */
export function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const target = candidate.toLowerCase();
  if (target === q) return 1000;
  if (target.startsWith(q)) return 800;

  const directIdx = target.indexOf(q);
  if (directIdx !== -1) {
    // Word boundary match scores higher
    const boundary = directIdx === 0 || /[\s\-_(:]/.test(target[directIdx - 1] ?? '');
    return boundary ? 650 - directIdx : 500 - directIdx;
  }

  // Multi-token match (all space-separated tokens must appear in target or subsequence)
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

  // Ordered character subsequence match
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

export interface SearchProfilesOptions {
  query?: string;
  category?: DeviceCategory | 'all';
  favorites: readonly string[];
  recentIds: readonly string[];
  customProfiles: readonly EqProfile[];
  limit?: number;
}

export interface RankedProfile {
  profile: EqProfile;
  isFavorite: boolean;
  isRecent: boolean;
  score: number;
}

/**
 * Searches profiles with Pinned/Favorites always first, followed by Recents (when query empty),
 * then relevance-sorted fuzzy matches.
 */
export function searchProfiles(options: SearchProfilesOptions): RankedProfile[] {
  const {
    query = '',
    category = 'all',
    favorites,
    recentIds,
    customProfiles,
    limit = 60,
  } = options;

  const favSet = new Set(favorites);
  const recentOrder = new Map(recentIds.map((id, idx) => [id, idx]));
  const all = getAllProfiles(customProfiles);
  const trimmed = query.trim();

  const ranked: RankedProfile[] = [];

  for (const profile of all) {
    if (category !== 'all' && profile.type !== category) continue;

    const isFavorite = favSet.has(profile.id);
    const isRecent = recentOrder.has(profile.id);

    let score = 1;
    if (trimmed) {
      const nameScore = fuzzyScore(trimmed, profile.name);
      const sourceScore = fuzzyScore(trimmed, profile.source) * 0.4;
      const typeScore = fuzzyScore(trimmed, profile.type) * 0.3;
      score = Math.max(nameScore, sourceScore, typeScore);
      if (score <= 0) continue;
    }

    ranked.push({ profile, isFavorite, isRecent, score });
  }

  ranked.sort((a, b) => {
    // Favorites always pin to top
    if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;

    if (!trimmed) {
      // Without search query: Flat first (if not fav), then recents, then custom, then starter/alpha
      if (a.profile.id === 'flat' && !a.isFavorite) return -1;
      if (b.profile.id === 'flat' && !b.isFavorite) return 1;
      if (a.isRecent !== b.isRecent) return a.isRecent ? -1 : 1;
      if (a.isRecent && b.isRecent) {
        return (recentOrder.get(a.profile.id) ?? 999) - (recentOrder.get(b.profile.id) ?? 999);
      }
      if (!!a.profile.isCustom !== !!b.profile.isCustom) return a.profile.isCustom ? -1 : 1;
      return a.profile.name.localeCompare(b.profile.name);
    }

    if (b.score !== a.score) return b.score - a.score;
    return a.profile.name.localeCompare(b.profile.name);
  });

  return ranked.slice(0, limit);
}
