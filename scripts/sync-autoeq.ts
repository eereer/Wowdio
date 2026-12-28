import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AUTOEQ_INDEX_URL,
  buildParametricEqUrl,
  parseAutoEqIndexMarkdown,
  slugifyModel,
} from '../src/data/index-parser';
import { parseAutoEqText } from '../src/dsp/autoeq-parser';
import { computeAutoPreampDb } from '../src/dsp/biquad-math';
import type {
  AutoEqIndexEntry,
  CompactAutoEqEntry,
  CompactAutoEqFilter,
} from '../src/dsp/types';

/**
 * Curated starter pack targets — all fetched directly from jaakkopasanen/AutoEq
 * (never hallucinated). Utility presets are purely functional non-headphone curves.
 */
const STARTER_TARGETS: Array<{ query: string; displayName?: string }> = [
  // Popular IEMs
  { query: 'Moondrop Chu 2', displayName: 'Moondrop Chu II' },
  { query: 'Moondrop Blessing 3' },
  { query: 'Truthear Hexa' },
  { query: 'Truthear x Crinacle Zero RED', displayName: 'Truthear x Crinacle Zero:Red' },
  { query: '7Hz Salnotes Zero' },
  { query: "TANGZU Wan'er S.G", displayName: "Tangzu Wan'er S.G" },
  { query: 'Shuoer S12', displayName: 'Letshuoer S12' },
  { query: 'Sennheiser IE 200' },
  { query: 'Shure SE215' },
  // Popular Over-Ears
  { query: 'Sennheiser HD 600' },
  { query: 'Sennheiser HD 650' },
  { query: 'Sony WH-1000XM4' },
  { query: 'Sony WH-1000XM5' },
  // Popular TWS
  { query: 'Apple AirPods Pro 2 (ANC mode)', displayName: 'Apple AirPods Pro 2' },
  { query: 'Samsung Galaxy Buds2 Pro' },
];

export const BUILTIN_UTILITY_PRESETS: CompactAutoEqEntry[] = [
  {
    id: 'flat',
    name: 'Flat',
    type: 'iem',
    source: 'Utility',
    preamp: 0,
    isUtility: true,
    filters: [],
  },
  {
    id: 'vocal-clarity',
    name: 'Vocal Clarity',
    type: 'iem',
    source: 'Utility',
    preamp: -3.4,
    isUtility: true,
    filters: [
      { t: 'HP', f: 75, g: 0, q: 0.71 },
      { t: 'LSC', f: 160, g: -2.0, q: 0.71 },
      { t: 'PK', f: 2400, g: 3.2, q: 1.0 },
      { t: 'PK', f: 4800, g: 1.5, q: 1.5 },
    ],
  },
  {
    id: 'late-night-cinema',
    name: 'Late-Night Cinema',
    type: 'over-ear',
    source: 'Utility',
    preamp: -2.6,
    isUtility: true,
    filters: [
      { t: 'LSC', f: 70, g: -4.0, q: 0.71 },
      { t: 'PK', f: 2200, g: 2.5, q: 0.9 },
      { t: 'HSC', f: 9000, g: -1.5, q: 0.71 },
    ],
    fxPreset: {
      nightMode: { enabled: true, strength: 0.75 },
    },
  },
  {
    id: 'slowed-reverb',
    name: 'Slowed + Reverb',
    type: 'over-ear',
    source: 'Utility',
    preamp: -2.6,
    isUtility: true,
    filters: [
      { t: 'LSC', f: 105, g: 2.5, q: 0.71 },
      { t: 'HSC', f: 8500, g: -1.8, q: 0.71 },
    ],
    fxPreset: {
      timePitch: { enabled: true, speed: 0.85, tapeLink: true, pitchSemitones: 0 },
      reverb: { enabled: true, space: 'dreamy', mix: 38, decaySec: 3.4, toneHz: 4800 },
    },
  },
];

async function fetchStarterCurve(
  entry: AutoEqIndexEntry,
  displayName?: string
): Promise<CompactAutoEqEntry | null> {
  const url = buildParametricEqUrl(entry);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AutoEQ-Studio-Sync/2.0' },
    });
    if (!res.ok) return null;

    const text = await res.text();
    const parsed = parseAutoEqText(text);
    if (parsed.filters.length === 0) return null;

    const filters: CompactAutoEqFilter[] = parsed.filters
      .filter((f) => f.enabled)
      .map((f) => ({
        t:
          f.type === 'lowshelf'
            ? 'LSC'
            : f.type === 'highshelf'
              ? 'HSC'
              : f.type === 'lowpass'
                ? 'LP'
                : f.type === 'highpass'
                  ? 'HP'
                  : 'PK',
        f: Math.round(f.frequency * 10) / 10,
        g: Math.round(f.gain * 10) / 10,
        q: Math.round(f.q * 100) / 100,
      }));

    if (filters.length === 0) return null;

    const preamp =
      parsed.preamp < 0
        ? Math.round(parsed.preamp * 10) / 10
        : Math.round(computeAutoPreampDb(parsed.filters) * 10) / 10;

    return {
      id: entry.id,
      name: displayName ?? entry.name,
      type: entry.type,
      source: entry.source,
      path: entry.path,
      preamp,
      filters,
    };
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const dataDir = resolve(process.cwd(), 'src', 'data');
  mkdirSync(dataDir, { recursive: true });
  const indexPath = resolve(dataDir, 'autoeq-index.json');
  const starterPath = resolve(dataDir, 'starter-iems.json');

  console.log(`Fetching AutoEq index from ${AUTOEQ_INDEX_URL}...`);
  let indexEntries: AutoEqIndexEntry[];

  try {
    const res = await fetch(AUTOEQ_INDEX_URL, {
      headers: { 'User-Agent': 'AutoEQ-Studio-Sync/2.0' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const md = await res.text();
    indexEntries = parseAutoEqIndexMarkdown(md, { onlyPreferredSources: false });
  } catch (err) {
    console.warn(
      `Warning: Unable to fetch AutoEq index online (${err instanceof Error ? err.message : String(err)}).`
    );
    if (!existsSync(starterPath)) {
      writeFileSync(starterPath, JSON.stringify(BUILTIN_UTILITY_PRESETS, null, 2) + '\n', 'utf8');
    }
    if (!existsSync(indexPath)) {
      writeFileSync(indexPath, '[]', 'utf8');
    }
    console.log('Preserved offline utility presets (never hallucinated headphone curves).');
    return;
  }

  // Match curated starter models and fetch their real verified ParametricEQ.txt curves
  const matchedStarters: Array<{ entry: AutoEqIndexEntry; displayName?: string }> = [];
  const seenIds = new Set<string>();

  for (const target of STARTER_TARGETS) {
    const qLower = target.query.toLowerCase();
    const match =
      indexEntries.find((e) => e.name.toLowerCase() === qLower) ??
      indexEntries.find((e) => e.name.toLowerCase().startsWith(qLower)) ??
      indexEntries.find((e) => e.name.toLowerCase().includes(qLower));

    if (match && !seenIds.has(match.id)) {
      seenIds.add(match.id);
      matchedStarters.push({ entry: match, displayName: target.displayName });
    }
  }

  console.log(`Fetching ${matchedStarters.length} verified starter ParametricEQ.txt curves...`);
  const fetchedStarters = await Promise.all(
    matchedStarters.map((m) => fetchStarterCurve(m.entry, m.displayName))
  );
  const validStarters = fetchedStarters.filter(
    (item): item is CompactAutoEqEntry => item !== null
  );

  // Align display names in index with starter pack friendly names where overridden
  const displayNameById = new Map(validStarters.map((s) => [s.id, s.name]));
  const finalIndex = indexEntries.map((entry) => ({
    ...entry,
    name: displayNameById.get(entry.id) ?? entry.name,
  }));

  writeFileSync(indexPath, JSON.stringify(finalIndex), 'utf8');

  // If starter sync succeeded, write utility presets + verified starter headphone profiles
  let starterOut: CompactAutoEqEntry[];
  if (validStarters.length > 0) {
    starterOut = [
      ...BUILTIN_UTILITY_PRESETS,
      ...validStarters.sort((a, b) => a.name.localeCompare(b.name)),
    ];
  } else if (existsSync(starterPath)) {
    const existing = JSON.parse(readFileSync(starterPath, 'utf8')) as CompactAutoEqEntry[];
    starterOut = existing;
  } else {
    starterOut = [...BUILTIN_UTILITY_PRESETS];
  }

  writeFileSync(starterPath, JSON.stringify(starterOut, null, 2) + '\n', 'utf8');

  const counts = {
    iem: finalIndex.filter((e) => e.type === 'iem').length,
    'over-ear': finalIndex.filter((e) => e.type === 'over-ear').length,
    tws: finalIndex.filter((e) => e.type === 'tws').length,
  };
  console.log(
    `✓ Wrote ${finalIndex.length} deduplicated models to src/data/autoeq-index.json ` +
      `(IEM: ${counts.iem}, Over-Ear: ${counts['over-ear']}, TWS: ${counts.tws}).`
  );
  console.log(
    `✓ Wrote ${starterOut.length} starter & utility profiles to src/data/starter-iems.json ` +
      `(${validStarters.length} verified AutoEq models + ${BUILTIN_UTILITY_PRESETS.length} utilities).`
  );

  // Sanity verify unique slugs
  const uniqueSlugs = new Set(finalIndex.map((e) => slugifyModel(e.id)));
  if (uniqueSlugs.size !== finalIndex.length) {
    console.warn(`Note: ${finalIndex.length - uniqueSlugs.size} duplicate IDs detected.`);
  }
}

main().catch((err) => {
  console.error('AutoEq sync failed:', err);
  process.exit(1);
});
