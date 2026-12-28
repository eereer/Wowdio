import type { ClipEvent, DspSettings, EqFilter } from '../dsp/types';
import type { AutoEqDbMeta } from '../storage/autoeq-db';

export interface ActiveTabStatus {
  tabId: number | null;
  tabTitle: string;
  tabUrl: string;
  captured: boolean;
  resolvedProfileId: string;
  resolvedProfileName: string;
  autoMatchedBy: 'site' | 'device' | null;
  autoMatchedLabel: string | null;
  autoBypassed: boolean;
  effectivePreampDb: number;
  clipping: boolean;
  /** Slim 1-line notice shown only if Firefox CORS/DRM blocks audio capture */
  drmNotice?: string;
  error?: string;
}

export interface MediaSpeedPayload {
  active: boolean;
  speed: number;
  preservesPitch: boolean;
}

export type RuntimeMessage =
  // Popup / Editor -> Background
  | { type: 'GET_STATUS'; tabId?: number }
  | { type: 'ENSURE_CAPTURE'; tabId?: number }
  | { type: 'STOP_CAPTURE'; tabId?: number }
  | { type: 'APPLY_STATE'; tabId?: number }
  | { type: 'SELECT_PROFILE'; profileId: string; tabId?: number }
  | { type: 'SET_SPECTRUM_SUBSCRIPTION'; enabled: boolean }
  | { type: 'REPORT_OUTPUT_DEVICE'; deviceLabel: string }
  | { type: 'GET_DB_META' }
  | { type: 'UPDATE_AUTOEQ_DB' }
  // Background -> Chromium Offscreen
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
  // Background -> Page Speed Controller (Chromium injected script)
  | { type: 'MEDIA_SPEED_UPDATE'; payload: MediaSpeedPayload }
  | { type: 'MEDIA_SPEED_RESET' }
  // Background -> Firefox Combined Content Script
  | {
      type: 'CONTENT_APPLY_AUDIO';
      filters: EqFilter[];
      manualPreampDb: number;
      dsp: DspSettings;
      speedPayload: MediaSpeedPayload;
    }
  | { type: 'CONTENT_SET_SPECTRUM'; enabled: boolean }
  | { type: 'CONTENT_PING' }
  // Offscreen / Content -> Background -> UI
  | { type: 'AUDIO_CLIP_EVENT'; tabId?: number; event: ClipEvent }
  | { type: 'AUDIO_SPECTRUM_FRAME'; tabId?: number; bins: number[] }
  | { type: 'AUDIO_CAPTURE_ENDED'; tabId: number }
  | { type: 'FIREFOX_DRM_NOTICE'; notice: string };

export interface SelectProfileResponse {
  ok: boolean;
  profileId: string;
  fetchedOnline?: boolean;
  error?: string;
  status?: ActiveTabStatus;
}

export interface UpdateDbResponse {
  ok: boolean;
  meta: AutoEqDbMeta;
  error?: string;
}
