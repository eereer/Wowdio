import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseAutoEqText } from '../src/dsp/autoeq-parser';
import { computeAutoPreampDb } from '../src/dsp/biquad-math';
import type { CompactAutoEqEntry, CompactAutoEqFilter, DeviceCategory } from '../src/dsp/types';

const AUTOEQ_RAW_BASE = 'https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results';
const INDEX_URL = `${AUTOEQ_RAW_BASE}/INDEX.md`;

interface IndexCandidate {
  name: string;
  relDir: string;
  rawSource: string;
  sourceLabel: string;
  priority: number;
  type: DeviceCategory;
  isPopular: boolean;
}

const SOURCE_CONFIG: Record<string, { label: string; priority: number }> = {
  oratory1990: { label: 'Oratory1990', priority: 1 },
  crinacle: { label: 'Crinacle', priority: 2 },
  'Super Review': { label: 'Super* Review', priority: 3 },
  Rtings: { label: 'RTINGS', priority: 4 },
};

const TWS_PATTERNS = [
  /\bairpods\b/i,
  /\bgalaxy buds/i,
  /\bwf-\d+/i,
  /\blinkbuds\b/i,
  /\btrue wireless\b/i,
  /\btws\b/i,
  /\bpixel buds/i,
  /\bnothing ear/i,
  /\bpowerbeats/i,
  /\bbeats (fit|studio|solo) buds?/i,
  /\bjabra elite/i,
  /\bfreebuds/i,
  /\boneplus buds/i,
  /\bquietcomfort earbuds/i,
  /\bliberty \d/i,
  /\bspace a40\b/i,
  /\bearbuds\b/i,
  /\bmoondrop space travel\b/i,
  /\bmoondrop sparks\b/i,
  /\beah-az\d+/i,
  /\benco\b/i,
  /\bbuds\d*\s*(pro|plus|live|fe|air)?\b/i,
];

const POPULAR_BRANDS = [
  'Moondrop',
  'Truthear',
  '7Hz',
  'Tangzu',
  'Letshuoer',
  'Sennheiser',
  'Shure',
  'Apple',
  'Samsung',
  'Sony',
  'Etymotic',
  'KZ',
  'Kiwi Ears',
  'ThieAudio',
  'Dunu',
  'FiiO',
  'Tin HiFi',
  'Blon',
  'Final',
  'Tanchjim',
  'AFUL',
  'Simgot',
  'QKZ',
  'CCA',
  'Audio-Technica',
  'Beyerdynamic',
  'HiFiMAN',
  'AKG',
  'Focal',
  'Audeze',
  'Bose',
  'Koss',
  'Philips',
  'Meze',
  'Campfire',
  '64 Audio',
  'Sony WF-',
  'Nothing Ear',
  'Google Pixel Buds',
];

const STARTER_TARGETS: Array<{ query: string; displayName?: string }> = [
  { query: 'Moondrop Chu 2', displayName: 'Moondrop Chu II' },
  { query: 'Moondrop Blessing 3' },
  { query: 'Truthear Hexa' },
  { query: 'Truthear x Crinacle Zero RED', displayName: 'Truthear x Crinacle Zero:Red' },
  { query: '7Hz Salnotes Zero' },
  { query: "TANGZU Wan'er S.G", displayName: "Tangzu Wan'er S.G" },
  { query: 'Shuoer S12', displayName: 'Letshuoer S12' },
  { query: 'Sennheiser IE 200' },
  { query: 'Shure SE215' },
  { query: 'Apple AirPods Pro 2 (ANC mode)', displayName: 'Apple AirPods Pro 2' },
  { query: 'Samsung Galaxy Buds2 Pro' },
];

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function classifyDevice(name: string, relDir: string): DeviceCategory {
  const lowerDir = relDir.toLowerCase();
  if (lowerDir.includes('over-ear') || lowerDir.includes('on-ear')) {
    return 'over-ear';
  }
  if (TWS_PATTERNS.some((rx) => rx.test(name))) {
    return 'tws';
  }
  return 'iem';
}

function isPopularName(name: string): boolean {
  const lower = name.toLowerCase();
  return POPULAR_BRANDS.some((b) => lower.startsWith(b.toLowerCase()));
}

function parseIndexMarkdown(md: string): IndexCandidate[] {
  const candidates: IndexCandidate[] = [];
  // Line format: - [Name](./source/rig-type/dir) by ...
  const lineRx = /^-\s+\[(.+?)\]\(\.\/(.+?)\)\s+by\s+/;

  for (const line of md.split(/\r?\n/)) {
    const match = lineRx.exec(line);
    if (!match) continue;

    const name = match[1]!.trim();
    const relDir = match[2]!.trim();
    const firstSlash = relDir.indexOf('/');
    if (firstSlash === -1) continue;

    const rawSource = decodeURIComponent(relDir.slice(0, firstSlash));
    const sourceInfo = SOURCE_CONFIG[rawSource];
    if (!sourceInfo) continue;

    // Skip overly niche target variants when a default exists
    if (/\(sample \d+\)/i.test(name)) continue;

    // Prefer 5128 / GRAS / standard measurements over obscure duplicate rigs within crinacle
    let priority = sourceInfo.priority * 10;
    if (relDir.includes('5128')) priority += 1;
    else if (relDir.includes('711')) priority += 2;
    else if (relDir.includes('GRAS')) priority += 0;

    candidates.push({
      name,
      relDir,
      rawSource,
      sourceLabel: sourceInfo.label,
      priority,
      type: classifyDevice(name, relDir),
      isPopular: isPopularName(name),
    });
  }

  return candidates;
}

function encodePathSegments(pathStr: string): string {
  // INDEX.md already URL-encodes spaces etc., decode then cleanly encode each segment
  return pathStr
    .split('/')
    .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
    .join('/');
}

async function fetchParametricEq(candidate: IndexCandidate): Promise<CompactAutoEqEntry | null> {
  const encodedDir = encodePathSegments(candidate.relDir);
  const dirSegments = candidate.relDir.split('/');
  const folderName = decodeURIComponent(dirSegments[dirSegments.length - 1] ?? candidate.name);
  const fileName = encodeURIComponent(`${folderName} ParametricEQ.txt`);
  const url = `${AUTOEQ_RAW_BASE}/${encodedDir}/${fileName}`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Wowdio-AutoEq-Sync/1.0' },
    });
    if (!res.ok) return null;

    const text = await res.text();
    const parsed = parseAutoEqText(text);
    if (parsed.filters.length === 0) return null;

    const compactFilters: CompactAutoEqFilter[] = parsed.filters
      .filter((f) => f.enabled)
      .map((f) => ({
        t: f.type === 'lowshelf' ? 'LSC' : f.type === 'highshelf' ? 'HSC' : 'PK',
        f: Math.round(f.frequency * 10) / 10,
        g: Math.round(f.gain * 10) / 10,
        q: Math.round(f.q * 100) / 100,
      }));

    if (compactFilters.length === 0) return null;

    const preamp =
      parsed.preamp < 0
        ? Math.round(parsed.preamp * 10) / 10
        : Math.round(computeAutoPreampDb(parsed.filters) * 10) / 10;

    return {
      id: `${slugify(candidate.name)}-${slugify(candidate.sourceLabel)}`,
      name: candidate.name,
      type: candidate.type,
      source: candidate.sourceLabel,
      preamp,
      filters: compactFilters,
    };
  } catch {
    return null;
  }
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function next(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]!);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const maxEntries = limitArg ? Number.parseInt(limitArg.split('=')[1] ?? '320', 10) : 320;
  const writeStarter = args.includes('--write-starter');

  console.log(`Fetching AutoEq index from ${INDEX_URL}...`);
  const indexRes = await fetch(INDEX_URL, {
    headers: { 'User-Agent': 'Wowdio-AutoEq-Sync/1.0' },
  });
  if (!indexRes.ok) {
    throw new Error(`Failed to fetch AutoEq INDEX.md: HTTP ${indexRes.status}`);
  }
  const indexMd = await indexRes.text();
  const allCandidates = parseIndexMarkdown(indexMd);
  console.log(`Parsed ${allCandidates.length} verified candidates from Oratory1990 / Crinacle / Super* Review / RTINGS.`);

  // Deduplicate by normalized model name, keeping best source priority
  const bestByName = new Map<string, IndexCandidate>();
  for (const c of allCandidates) {
    const key = slugify(c.name);
    const existing = bestByName.get(key);
    if (!existing || c.priority < existing.priority) {
      bestByName.set(key, c);
    }
  }

  const deduped = Array.from(bestByName.values());

  // Always include starter pack matches first
  const selectedKeys = new Set<string>();
  const selected: IndexCandidate[] = [];
  const starterDisplayByKey = new Map<string, string>();

  for (const target of STARTER_TARGETS) {
    const tLower = target.query.toLowerCase();
    // Exact match first, then prefix/substring match
    const match =
      deduped.find((c) => c.name.toLowerCase() === tLower) ??
      deduped.find((c) => c.name.toLowerCase().startsWith(tLower)) ??
      deduped.find((c) => c.name.toLowerCase().includes(tLower));
    if (match) {
      const key = slugify(match.name);
      if (!selectedKeys.has(key)) {
        selectedKeys.add(key);
        selected.push(match);
        starterDisplayByKey.set(key, target.displayName ?? match.name);
      }
    }
  }

  // Sort remaining prioritizing IEMs & popular models from top measurement rigs
  const remaining = deduped
    .filter((c) => !selectedKeys.has(slugify(c.name)))
    .sort((a, b) => {
      // Popular brands first
      if (a.isPopular !== b.isPopular) return a.isPopular ? -1 : 1;
      // Prioritize IEMs & TWS, while still keeping generous over-ear representation
      const typeRank = (t: DeviceCategory) => (t === 'iem' ? 0 : t === 'tws' ? 1 : 2);
      if (typeRank(a.type) !== typeRank(b.type)) return typeRank(a.type) - typeRank(b.type);
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.name.localeCompare(b.name);
    });

  // Allocate balanced slots so all 3 categories (IEM, Over-Ear, TWS) are well represented
  const iems = remaining.filter((c) => c.type === 'iem');
  const overEars = remaining.filter((c) => c.type === 'over-ear');
  const tws = remaining.filter((c) => c.type === 'tws');

  const budget = Math.max(0, maxEntries - selected.length);
  const iemBudget = Math.round(budget * 0.58);
  const overEarBudget = Math.round(budget * 0.28);
  const twsBudget = Math.max(0, budget - iemBudget - overEarBudget);

  for (const bucket of [
    iems.slice(0, iemBudget),
    overEars.slice(0, overEarBudget),
    tws.slice(0, twsBudget),
  ]) {
    for (const c of bucket) {
      selected.push(c);
    }
  }

  console.log(`Fetching ${selected.length} ParametricEQ.txt profiles concurrently...`);
  const fetched = await runPool(selected, 16, fetchParametricEq);
  const validEntries = fetched
    .filter((entry): entry is CompactAutoEqEntry => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name));

  const dataDir = resolve(process.cwd(), 'src', 'data');
  mkdirSync(dataDir, { recursive: true });

  const dbPath = resolve(dataDir, 'autoeq-db.json');
  writeFileSync(dbPath, JSON.stringify(validEntries), 'utf8');

  const counts = {
    iem: validEntries.filter((e) => e.type === 'iem').length,
    'over-ear': validEntries.filter((e) => e.type === 'over-ear').length,
    tws: validEntries.filter((e) => e.type === 'tws').length,
  };
  console.log(
    `Wrote ${validEntries.length} verified profiles to src/data/autoeq-db.json ` +
      `(IEM: ${counts.iem}, Over-Ear: ${counts['over-ear']}, TWS: ${counts.tws}).`
  );

  if (writeStarter) {
    const starterEntries = validEntries
      .filter((e) => starterDisplayByKey.has(slugify(e.name)))
      .map((e) => {
        const displayName = starterDisplayByKey.get(slugify(e.name)) ?? e.name;
        return { ...e, name: displayName };
      });
    const flatEntry: CompactAutoEqEntry = {
      id: 'flat',
      name: 'Flat',
      type: 'iem',
      source: 'Built-in',
      preamp: 0,
      filters: [],
    };
    const starterOut = [flatEntry, ...starterEntries];
    const starterPath = resolve(dataDir, 'starter-iems.json');
    writeFileSync(starterPath, JSON.stringify(starterOut, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${starterOut.length} starter profiles to src/data/starter-iems.json.`);
  }
}

main().catch((err) => {
  console.error('AutoEq sync failed:', err);
  process.exit(1);
});
