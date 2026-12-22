import type { ClipEvent, DspSettings, EqFilter } from '../dsp/types';

export interface ActiveTabStatus {
  tabId: number | null;
  tabTitle: string;
  tabUrl: string;
  captured: boolean;
  resolvedProfileId: string;
  autoMatchedBy: 'site' | 'device' | null;
  autoMatchedLabel: string | null;
  effectivePreampDb: number;
  clipping: boolean;
  error?: string;
}

export type RuntimeMessage =
  // Popup / Editor -> Background
  | { type: 'GET_STATUS'; tabId?: number }
  | { type: 'ENSURE_CAPTURE'; tabId?: number }
  | { type: 'STOP_CAPTURE'; tabId?: number }
  | { type: 'APPLY_STATE'; tabId?: number }
  | { type: 'SET_SPECTRUM_SUBSCRIPTION'; enabled: boolean }
  | { type: 'REPORT_OUTPUT_DEVICE'; deviceLabel: string }
  // Background -> Offscreen (Chrome)
  | {
      type: 'OFFSCREEN_START_TAB';
      tabId: number;
      streamId: string;
      filters: EqFilter[];
      manualPreampDb: number;
      dsp: DspSettings;
    }
  | {
      type: 'OFFSCREEN_UPDATE_TAB';
      tabId: number;
      filters: EqFilter[];
      manualPreampDb: number;
      dsp: DspSettings;
    }
  | { type: 'OFFSCREEN_STOP_TAB'; tabId: number }
  | { type: 'OFFSCREEN_SET_SPECTRUM'; enabled: boolean; tabId: number | null }
  // Background -> Firefox Content Script
  | {
      type: 'CONTENT_APPLY_AUDIO';
      filters: EqFilter[];
      manualPreampDb: number;
      dsp: DspSettings;
    }
  | { type: 'CONTENT_SET_SPECTRUM'; enabled: boolean }
  | { type: 'CONTENT_PING' }
  // Offscreen / Content -> Background -> UI
  | { type: 'AUDIO_CLIP_EVENT'; tabId?: number; event: ClipEvent }
  | { type: 'AUDIO_SPECTRUM_FRAME'; tabId?: number; bins: number[] }
  | { type: 'AUDIO_CAPTURE_ENDED'; tabId: number };
