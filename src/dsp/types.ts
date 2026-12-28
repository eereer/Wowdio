export type FilterType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass';

export type EqMode = 'parametric' | 'graphic';

export const GRAPHIC_BAND_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export interface EqFilter {
  id: string;
  enabled: boolean;
  type: FilterType;
  frequency: number; // Hz (20 - 20000)
  gain: number;      // dB (-24 to +24)
  q: number;         // Q factor (0.1 to 18)
}

export type DeviceCategory = 'iem' | 'over-ear' | 'tws';

export type ReverbSpace = 'room' | 'hall' | 'cathedral' | 'plate' | 'dreamy';

export interface AutoEqIndexEntry {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  /** Relative folder path inside AutoEq results/, e.g. "oratory1990/in-ear/Truthear Hexa" */
  path: string;
}

export interface EqProfile {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  preamp: number;
  filters: EqFilter[];
  eqMode?: EqMode;
  graphicGains?: number[];
  /** Optional FX preset hints (e.g., Slowed + Reverb utility preset) */
  fxPreset?: {
    timePitch?: Partial<TimePitchSettings>;
    reverb?: Partial<ReverbSettings>;
    nightMode?: Partial<NightModeSettings>;
  };
  isCustom?: boolean;
  isBuiltin?: boolean;
  isUtility?: boolean;
}

export interface CompactAutoEqFilter {
  t: 'PK' | 'LSC' | 'HSC' | 'LP' | 'HP';
  f: number;
  g: number;
  q: number;
}

export interface CompactAutoEqEntry {
  id: string;
  name: string;
  type: DeviceCategory;
  source: string;
  path?: string;
  preamp: number;
  filters: CompactAutoEqFilter[];
  isUtility?: boolean;
  fxPreset?: EqProfile['fxPreset'];
}

export interface TimePitchSettings {
  enabled: boolean;
  /** Playback speed: 0.25 to 2.0 (0.05 steps) */
  speed: number;
  /** Tape/Vinyl link: when true, preservesPitch = false and pitch worklet bypassed */
  tapeLink: boolean;
  /** Independent pitch shift in semitones: -12 to +12 (0.5 steps); bypassed at 0 */
  pitchSemitones: number;
}

export interface ReverbSettings {
  enabled: boolean;
  space: ReverbSpace;
  /** Wet mix percentage: 0 to 100 */
  mix: number;
  /** Decay time in seconds: 0.4 to 6.0 */
  decaySec: number;
  /** Low-pass damping cutoff in Hz: 1000 to 16000 */
  toneHz: number;
}

export type CrossfeedPreset = 'default' | 'cmoy' | 'jmeier';

export interface CrossfeedSettings {
  enabled: boolean;
  preset: CrossfeedPreset;
  /** Depth 0.0 to 1.0 (maps to BS2B feed attenuation) */
  depth: number;
  /** Low-pass cutoff Hz (500 - 1000) */
  cutoffHz: number;
}

export interface LoudnessSettings {
  enabled: boolean;
  /** Strength multiplier: 0.0 to 1.0 */
  strength: number;
}

export interface NightModeSettings {
  enabled: boolean;
  /** Compression & dialogue presence intensity: 0.0 to 1.0 */
  strength: number;
}

export interface BalanceSettings {
  enabled: boolean;
  /** -1.0 (left) to +1.0 (right) */
  pan: number;
  /** Independent left linear gain: 0.0 to 1.0 */
  leftGain: number;
  /** Independent right linear gain: 0.0 to 1.0 */
  rightGain: number;
  mono: boolean;
}

export interface LimiterSettings {
  enabled: boolean;
  /** Threshold in dBFS (-6.0 to -0.1) */
  thresholdDb: number;
}

export interface DspSettings {
  masterEnabled: boolean;
  bypass: boolean;
  autoPreamp: boolean;
  eqMode: EqMode;
  /** 10-band ISO octave gains (-15 to +15 dB) */
  graphicGains: number[];
  /** Master volume percentage: 0 to 150 */
  volume: number;
  timePitch: TimePitchSettings;
  reverb: ReverbSettings;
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
  format: 'parametric' | 'graphic' | 'unknown';
  preamp: number;
  filters: EqFilter[];
  graphicGains?: number[];
  warnings: string[];
}

export const DEFAULT_GRAPHIC_GAINS: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const DEFAULT_DSP_SETTINGS: DspSettings = {
  masterEnabled: true,
  bypass: false,
  autoPreamp: true,
  eqMode: 'parametric',
  graphicGains: [...DEFAULT_GRAPHIC_GAINS],
  volume: 100,
  timePitch: {
    enabled: false,
    speed: 1.0,
    tapeLink: false,
    pitchSemitones: 0,
  },
  reverb: {
    enabled: false,
    space: 'hall',
    mix: 25,
    decaySec: 1.8,
    toneHz: 6500,
  },
  crossfeed: {
    enabled: false,
    preset: 'default',
    depth: 0.5,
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

export function graphicGainsToFilters(gains: readonly number[]): EqFilter[] {
  return GRAPHIC_BAND_FREQUENCIES.map((freq, idx) => {
    const g = gains[idx] ?? 0;
    return {
      id: `geq-${freq}`,
      enabled: Math.abs(g) > 0.01,
      type: 'peaking',
      frequency: freq,
      gain: Math.max(-15, Math.min(15, g)),
      q: 1.41,
    };
  });
}

export function expandCompactEntry(entry: CompactAutoEqEntry): EqProfile {
  return {
    id: entry.id,
    name: entry.name,
    type: entry.type,
    source: entry.source,
    preamp: entry.preamp,
    isBuiltin: true,
    isUtility: entry.isUtility,
    fxPreset: entry.fxPreset,
    filters: entry.filters.map((flt, idx) => ({
      id: `f-${idx + 1}`,
      enabled: true,
      type:
        flt.t === 'LSC'
          ? 'lowshelf'
          : flt.t === 'HSC'
            ? 'highshelf'
            : flt.t === 'LP'
              ? 'lowpass'
              : flt.t === 'HP'
                ? 'highpass'
                : 'peaking',
      frequency: flt.f,
      gain: flt.g,
      q: flt.q,
    })),
  };
}
