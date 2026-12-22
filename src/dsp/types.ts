export type FilterType = 'peaking' | 'lowshelf' | 'highshelf';

export interface EqFilter {
  id: string;
  enabled: boolean;
  type: FilterType;
  frequency: number; // Hz (20 - 20000)
  gain: number;      // dB (-24 to +24)
  q: number;         // Q factor (0.1 to 18)
}

export type DeviceCategory = 'iem' | 'over-ear' | 'tws';

export interface EqProfile {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  preamp: number; // Recommended preamp in dB (<= 0); Auto-Preamp recomputes dynamically too
  filters: EqFilter[];
  isCustom?: boolean;
  isBuiltin?: boolean;
}

/** Compact JSON format stored in autoeq-db.json and starter-iems.json */
export interface CompactAutoEqFilter {
  t: 'PK' | 'LSC' | 'HSC';
  f: number;
  g: number;
  q: number;
}

export interface CompactAutoEqEntry {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  preamp: number;
  filters: CompactAutoEqFilter[];
}

export type CrossfeedPreset = 'default' | 'cmoy' | 'jmeier';

export interface CrossfeedSettings {
  enabled: boolean;
  preset: CrossfeedPreset;
  /** Feed level in dB (e.g. 4.5 to 9.5) */
  feedDb: number;
  /** Low-pass cutoff frequency in Hz (e.g. 650 to 700) */
  cutoffHz: number;
}

export interface LoudnessSettings {
  enabled: boolean;
  /** Strength multiplier (0.0 to 1.0) for ISO 226 compensation at low volume */
  strength: number;
}

export interface NightModeSettings {
  enabled: boolean;
  /** Compression intensity (0.0 to 1.0) */
  strength: number;
}

export interface BalanceSettings {
  enabled: boolean;
  /** -1.0 (full left) to +1.0 (full right), 0 = center */
  pan: number;
  /** Independent left trim in dB (-12 to 0) */
  leftGain: number;
  /** Independent right trim in dB (-12 to 0) */
  rightGain: number;
  mono: boolean;
}

export interface LimiterSettings {
  enabled: boolean;
  /** Threshold in dBFS (-6 to -0.1) */
  thresholdDb: number;
}

export interface DspSettings {
  masterEnabled: boolean;
  bypass: boolean;
  autoPreamp: boolean;
  /** Volume percentage: 0 to 150 (100 = unity 0 dB) */
  volume: number;
  crossfeed: CrossfeedSettings;
  loudness: LoudnessSettings;
  nightMode: NightModeSettings;
  balance: BalanceSettings;
  limiter: LimiterSettings;
}

export interface ClipEvent {
  clipping: boolean;
  peakLinear: number;
  peakDbfs: number;
  timestamp: number;
}

export interface AutoEqParseResult {
  preamp: number;
  filters: EqFilter[];
  warnings: string[];
}

export const DEFAULT_DSP_SETTINGS: DspSettings = {
  masterEnabled: true,
  bypass: false,
  autoPreamp: true,
  volume: 100,
  crossfeed: {
    enabled: false,
    preset: 'default',
    feedDb: 4.5,
    cutoffHz: 700,
  },
  loudness: {
    enabled: false,
    strength: 0.75,
  },
  nightMode: {
    enabled: false,
    strength: 0.65,
  },
  balance: {
    enabled: false,
    pan: 0,
    leftGain: 1,
    rightGain: 1,
    mono: false,
  },
  limiter: {
    enabled: true,
    thresholdDb: -0.5,
  },
};

export function expandCompactEntry(entry: CompactAutoEqEntry): EqProfile {
  return {
    id: entry.id,
    name: entry.name,
    type: entry.type,
    source: entry.source,
    preamp: entry.preamp,
    isBuiltin: true,
    filters: entry.filters.map((flt, idx) => ({
      id: `f-${idx + 1}`,
      enabled: true,
      type: flt.t === 'LSC' ? 'lowshelf' : flt.t === 'HSC' ? 'highshelf' : 'peaking',
      frequency: flt.f,
      gain: flt.g,
      q: flt.q,
    })),
  };
}
