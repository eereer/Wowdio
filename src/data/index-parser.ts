import type { AutoEqIndexEntry, DeviceCategory } from '../dsp/types';

export const AUTOEQ_RAW_BASE =
  'https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results';
export const AUTOEQ_INDEX_URL = `${AUTOEQ_RAW_BASE}/INDEX.md`;

interface SourceMeta {
  label: string;
  rank: number;
}

const SOURCE_RANKING: Record<string, SourceMeta> = {
  oratory1990: { label: 'Oratory1990', rank: 1 },
  crinacle: { label: 'Crinacle', rank: 2 },
  'Super Review': { label: 'Super* Review', rank: 3 },
  Rtings: { label: 'RTINGS', rank: 4 },
  Innerfidelity: { label: 'Innerfidelity', rank: 5 },
  Headphonecom: { label: 'Headphone.com', rank: 6 },
  HypetheSonics: { label: 'HypetheSonics', rank: 7 },
};

const TWS_PATTERNS = [
  /\bairpods\b/i,
  /\bgalaxy buds/i,
  /\bwf-\d+/i,
  /\blinkbuds\b/i,
  /\btrue wireless\b/i,
  /\btws\b/i,
  /\bpixel buds\b/i,
  /\bnothing ear\b/i,
  /\bpowerbeats\b/i,
  /\bbeats (fit|studio|solo) buds?/i,
  /\bjabra elite\b/i,
  /\bfreebuds\b/i,
  /\boneplus buds\b/i,
  /\bquietcomfort earbuds\b/i,
  /\bliberty \d/i,
  /\bspace a40\b/i,
  /\bearbuds\b/i,
  /\bmoondrop space travel\b/i,
  /\bmoondrop sparks\b/i,
  /\beah-az\d+/i,
  /\benco\b/i,
  /\bbuds\d*\s*(pro|plus|live|fe|air)?\b/i,
];

export function slugifyModel(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function classifyDeviceType(name: string, relPath: string): DeviceCategory {
  const lowerPath = relPath.toLowerCase();
  if (lowerPath.includes('over-ear') || lowerPath.includes('on-ear')) {
    return 'over-ear';
  }
  if (TWS_PATTERNS.some((rx) => rx.test(name))) {
    return 'tws';
  }
  return 'iem';
}

export function normalizeSourceLabel(rawSource: string): { label: string; rank: number } {
  const direct = SOURCE_RANKING[rawSource];
  if (direct) return direct;
  const lowerKey = Object.keys(SOURCE_RANKING).find(
    (k) => k.toLowerCase() === rawSource.toLowerCase()
  );
  if (lowerKey) return SOURCE_RANKING[lowerKey]!;
  return { label: rawSource, rank: 20 };
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function decodeRelativePath(encodedRelPath: string): string {
  return encodedRelPath
    .split('/')
    .map((seg) => safeDecode(seg))
    .join('/');
}

export function buildParametricEqUrl(entry: Pick<AutoEqIndexEntry, 'path' | 'name'>): string {
  const segments = entry.path.split('/').filter(Boolean);
  const folderName = segments[segments.length - 1] ?? entry.name;
  const encodedPath = segments.map((s) => encodeURIComponent(s)).join('/');
  const encodedFile = encodeURIComponent(`${folderName} ParametricEQ.txt`);
  return `${AUTOEQ_RAW_BASE}/${encodedPath}/${encodedFile}`;
}

export interface ParsedIndexCandidate extends AutoEqIndexEntry {
  priority: number;
}

/**
 * Parses `jaakkopasanen/AutoEq/results/INDEX.md` into deduplicated, ranked AutoEqIndexEntry items.
 * Prioritizes Oratory1990 > Crinacle > Super* Review > RTINGS > Innerfidelity.
 */
export function parseAutoEqIndexMarkdown(
  markdown: string,
  options: { onlyPreferredSources?: boolean } = {}
): AutoEqIndexEntry[] {
  const { onlyPreferredSources = false } = options;
  const lineRx = /^-\s+\[(.+?)\]\(\.\/(.+?)\)\s+by\s+/;
  const bestBySlug = new Map<string, ParsedIndexCandidate>();

  for (const rawLine of markdown.split(/\r?\n/)) {
    const match = lineRx.exec(rawLine.trim());
    if (!match) continue;

    const name = match[1]!.trim();
    const rawRelPath = match[2]!.trim();
    if (!name || !rawRelPath) continue;
    if (/\(sample \d+\)/i.test(name)) continue;

    const decodedPath = decodeRelativePath(rawRelPath);
    const firstSlash = decodedPath.indexOf('/');
    if (firstSlash === -1) continue;

    const rawSource = decodedPath.slice(0, firstSlash);
    const { label: source, rank } = normalizeSourceLabel(rawSource);
    if (onlyPreferredSources && rank > 5) continue;

    // Fine-grained rig tiebreaker (prefer GRAS / 5128 over older couplers within same source)
    let rigOffset = 3;
    const lowerPath = decodedPath.toLowerCase();
    if (lowerPath.includes('gras')) rigOffset = 0;
    else if (lowerPath.includes('5128') || lowerPath.includes('4620')) rigOffset = 1;
    else if (lowerPath.includes('711')) rigOffset = 2;

    const priority = rank * 10 + rigOffset;
    const slug = slugifyModel(name);
    if (!slug) continue;

    const existing = bestBySlug.get(slug);
    if (!existing || priority < existing.priority) {
      bestBySlug.set(slug, {
        id: `${slug}-${slugifyModel(source)}`,
        name,
        type: classifyDeviceType(name, decodedPath),
        source,
        path: decodedPath,
        priority,
      });
    }
  }

  return Array.from(bestBySlug.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ priority: _priority, ...entry }) => entry);
}
