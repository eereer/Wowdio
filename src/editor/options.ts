import type {
  ActiveTabStatus,
  RuntimeMessage,
  SelectProfileResponse,
  UpdateDbResponse,
} from '../capture/messages';
import { resolveProfileForTabSync } from '../capture/profile-resolver';
import { buildCatalog, searchCatalog } from '../data/catalog';
import { formatAutoEqText, parseAutoEqText } from '../dsp/autoeq-parser';
import {
  computeAutoPreampDb,
  computeCompositeResponseDb,
  computeIso226Compensation,
  generateLogFrequencies,
} from '../dsp/biquad-math';
import {
  DEFAULT_GRAPHIC_GAINS,
  GRAPHIC_BAND_FREQUENCIES,
  graphicGainsToFilters,
  type AutoEqIndexEntry,
  type CrossfeedPreset,
  type DeviceCategory,
  type EqFilter,
  type EqMode,
  type EqProfile,
  type FilterType,
  type ReverbSpace,
} from '../dsp/types';
import { ext, sendRuntimeMessage } from '../shared/browser-api';
import {
  dbToY,
  formatFrequency,
  freqToX,
  MAX_FREQ,
  MIN_FREQ,
  xToFreq,
  yToDb,
} from '../shared/curve-renderer';
import {
  getAutoEqDbMeta,
  getAutoEqIndex,
  type AutoEqDbMeta,
} from '../storage/autoeq-db';
import {
  AUTO_BYPASS_PROFILE_ID,
  createExportBundle,
  loadState,
  parseExportBundle,
  patchState,
  subscribeStateChanges,
  switchAbSlot,
  type PersistedState,
} from '../storage/storage';

// ---- DOM References ----
const powerBtn = document.getElementById('ed-power-btn') as HTMLButtonElement;
const profileNameEl = document.getElementById('ed-profile-name') as HTMLSpanElement;
const autoBadge = document.getElementById('ed-auto-badge') as HTMLSpanElement;
const modifiedBadge = document.getElementById('ed-modified-badge') as HTMLSpanElement;
const clipPill = document.getElementById('ed-clip-pill') as HTMLSpanElement;
const preampPill = document.getElementById('ed-preamp-pill') as HTMLDivElement;
const preampValEl = document.getElementById('ed-preamp-value') as HTMLSpanElement;
const volumeSlider = document.getElementById('ed-volume') as HTMLInputElement;
const volumeValEl = document.getElementById('ed-volume-val') as HTMLSpanElement;
const bypassBtn = document.getElementById('ed-bypass-btn') as HTMLButtonElement;

const eqModeGroup = document.getElementById('eq-mode-group') as HTMLDivElement;
const abSlotGroup = document.getElementById('ab-slot-group') as HTMLDivElement;
const btnFftToggle = document.getElementById('btn-fft-toggle') as HTMLButtonElement;
const btnAddBand = document.getElementById('btn-add-band') as HTMLButtonElement;
const btnSaveCustom = document.getElementById('btn-save-custom') as HTMLButtonElement;
const btnResetEq = document.getElementById('btn-reset-eq') as HTMLButtonElement;

const graphWrap = document.getElementById('graph-wrap') as HTMLDivElement;
const canvas = document.getElementById('eq-canvas') as HTMLCanvasElement;
const tooltip = document.getElementById('node-tooltip') as HTMLDivElement;
const ttType = document.getElementById('tt-type') as HTMLSpanElement;
const ttFreq = document.getElementById('tt-freq') as HTMLSpanElement;
const ttGain = document.getElementById('tt-gain') as HTMLSpanElement;
const ttQ = document.getElementById('tt-q') as HTMLSpanElement;

const nodeBar = document.getElementById('node-bar') as HTMLDivElement;
const nbType = document.getElementById('nb-type') as HTMLSelectElement;
const nbFreq = document.getElementById('nb-freq') as HTMLInputElement;
const nbGainWrap = document.getElementById('nb-gain-wrap') as HTMLLabelElement;
const nbGain = document.getElementById('nb-gain') as HTMLInputElement;
const nbQ = document.getElementById('nb-q') as HTMLInputElement;
const nbToggle = document.getElementById('nb-toggle') as HTMLButtonElement;
const nbDelete = document.getElementById('nb-delete') as HTMLButtonElement;

const graphicWrap = document.getElementById('graphic-wrap') as HTMLDivElement;
const graphicSlidersEl = document.getElementById('graphic-sliders') as HTMLDivElement;

// DSP & FX Rack
const cardTimePitch = document.getElementById('card-timepitch') as HTMLElement;
const dspTpOn = document.getElementById('dsp-tp-on') as HTMLInputElement;
const tpSpeed = document.getElementById('tp-speed') as HTMLInputElement;
const tpSpeedVal = document.getElementById('tp-speed-val') as HTMLSpanElement;
const tpTapeLink = document.getElementById('tp-tape-link') as HTMLInputElement;
const tpPitchRow = document.getElementById('tp-pitch-row') as HTMLDivElement;
const tpPitch = document.getElementById('tp-pitch') as HTMLInputElement;
const tpPitchVal = document.getElementById('tp-pitch-val') as HTMLSpanElement;

const cardReverb = document.getElementById('card-reverb') as HTMLElement;
const dspReverbOn = document.getElementById('dsp-reverb-on') as HTMLInputElement;
const revSpaceGroup = document.getElementById('rev-space-group') as HTMLDivElement;
const revMix = document.getElementById('rev-mix') as HTMLInputElement;
const revMixVal = document.getElementById('rev-mix-val') as HTMLSpanElement;
const revDecay = document.getElementById('rev-decay') as HTMLInputElement;
const revDecayVal = document.getElementById('rev-decay-val') as HTMLSpanElement;
const revTone = document.getElementById('rev-tone') as HTMLInputElement;
const revToneVal = document.getElementById('rev-tone-val') as HTMLSpanElement;

const cardCrossfeed = document.getElementById('card-crossfeed') as HTMLElement;
const dspCrossfeedOn = document.getElementById('dsp-crossfeed-on') as HTMLInputElement;
const cfPresetGroup = document.getElementById('cf-preset-group') as HTMLDivElement;
const cfDepth = document.getElementById('cf-depth') as HTMLInputElement;
const cfDepthVal = document.getElementById('cf-depth-val') as HTMLSpanElement;
const cfCutoff = document.getElementById('cf-cutoff') as HTMLInputElement;
const cfCutoffVal = document.getElementById('cf-cutoff-val') as HTMLSpanElement;

const cardLoudness = document.getElementById('card-loudness') as HTMLElement;
const dspLoudnessOn = document.getElementById('dsp-loudness-on') as HTMLInputElement;
const loudnessStrength = document.getElementById('loudness-strength') as HTMLInputElement;
const loudnessStrengthVal = document.getElementById('loudness-strength-val') as HTMLSpanElement;
const loudnessLiveHint = document.getElementById('loudness-live-hint') as HTMLDivElement;

const cardBalance = document.getElementById('card-balance') as HTMLElement;
const dspBalanceOn = document.getElementById('dsp-balance-on') as HTMLInputElement;
const balPan = document.getElementById('bal-pan') as HTMLInputElement;
const balPanVal = document.getElementById('bal-pan-val') as HTMLSpanElement;
const balLeft = document.getElementById('bal-left') as HTMLInputElement;
const balLeftVal = document.getElementById('bal-left-val') as HTMLSpanElement;
const balRight = document.getElementById('bal-right') as HTMLInputElement;
const balRightVal = document.getElementById('bal-right-val') as HTMLSpanElement;
const balMono = document.getElementById('bal-mono') as HTMLInputElement;

const cardDynamics = document.getElementById('card-dynamics') as HTMLElement;
const dspDynamicsOn = document.getElementById('dsp-dynamics-on') as HTMLInputElement;
const dspLimiterOn = document.getElementById('dsp-limiter-on') as HTMLInputElement;
const limThreshRow = document.getElementById('lim-thresh-row') as HTMLDivElement;
const limThresh = document.getElementById('lim-thresh') as HTMLInputElement;
const limThreshVal = document.getElementById('lim-thresh-val') as HTMLSpanElement;
const dspNightOn = document.getElementById('dsp-night-on') as HTMLInputElement;
const nightStrengthRow = document.getElementById('night-strength-row') as HTMLDivElement;
const nightStrength = document.getElementById('night-strength') as HTMLInputElement;
const nightStrengthVal = document.getElementById('night-strength-val') as HTMLSpanElement;

// Section 3: Library, Import & Rules
const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
const paneLibrary = document.getElementById('pane-library') as HTMLDivElement;
const paneImport = document.getElementById('pane-import') as HTMLDivElement;
const paneRules = document.getElementById('pane-rules') as HTMLDivElement;
const dbMetaWrap = document.getElementById('db-meta-wrap') as HTMLDivElement;
const dbMetaText = document.getElementById('db-meta-text') as HTMLSpanElement;
const btnUpdateDb = document.getElementById('btn-update-db') as HTMLButtonElement;

const libSearch = document.getElementById('lib-search') as HTMLInputElement;
const libCatChips = Array.from(document.querySelectorAll<HTMLButtonElement>('#lib-cat-chips .chip'));
const libStatus = document.getElementById('lib-status') as HTMLDivElement;
const libList = document.getElementById('lib-list') as HTMLDivElement;

const importDropzone = document.getElementById('import-dropzone') as HTMLDivElement;
const impName = document.getElementById('imp-name') as HTMLInputElement;
const impType = document.getElementById('imp-type') as HTMLSelectElement;
const impText = document.getElementById('imp-text') as HTMLTextAreaElement;
const impStatus = document.getElementById('imp-status') as HTMLSpanElement;
const btnCopyApo = document.getElementById('btn-copy-apo') as HTMLButtonElement;
const btnImportApo = document.getElementById('btn-import-apo') as HTMLButtonElement;
const btnExportJson = document.getElementById('btn-export-json') as HTMLButtonElement;
const inputImportJson = document.getElementById('input-import-json') as HTMLInputElement;

const sitePatternInput = document.getElementById('site-pattern') as HTMLInputElement;
const siteProfileSelect = document.getElementById('site-profile') as HTMLSelectElement;
const btnAddSiteRule = document.getElementById('btn-add-site-rule') as HTMLButtonElement;
const siteRulesList = document.getElementById('site-rules-list') as HTMLDivElement;

const optinDeviceSwitch = document.getElementById('optin-device-switch') as HTMLInputElement;
const deviceOptinBody = document.getElementById('device-optin-body') as HTMLDivElement;
const btnRefreshDevices = document.getElementById('btn-refresh-devices') as HTMLButtonElement;
const deviceStatusEl = document.getElementById('device-status') as HTMLSpanElement;
const deviceMatchInput = document.getElementById('device-match') as HTMLInputElement;
const detectedDevicesList = document.getElementById('detected-devices') as HTMLDataListElement;
const deviceProfileSelect = document.getElementById('device-profile') as HTMLSelectElement;
const btnAddDeviceRule = document.getElementById('btn-add-device-rule') as HTMLButtonElement;
const deviceRulesList = document.getElementById('device-rules-list') as HTMLDivElement;

// ---- State ----
let state: PersistedState;
let tabStatus: ActiveTabStatus | null = null;
let indexEntries: AutoEqIndexEntry[] = [];
let dbMeta: AutoEqDbMeta = { modelCount: 0, cachedProfileCount: 0, lastUpdated: null };
let spectrumBins: number[] = [];
let libCategory: DeviceCategory | 'all' | 'fav' = 'all';

const PAD = { left: 42, right: 18, top: 20, bottom: 26 };
const GRAPH_FREQS = generateLogFrequencies(260, MIN_FREQ, MAX_FREQ);
let hoveredNodeIdx = -1;
let selectedNodeIdx = -1;
let draggingNodeIdx = -1;
let clipTimer: ReturnType<typeof setTimeout> | null = null;
let saveDebounce: ReturnType<typeof setTimeout> | null = null;
let workingFilters: EqFilter[] = [];
let deviceListenerAttached = false;

function getEffectiveFiltersForDisplay(): EqFilter[] {
  if (state?.dsp.eqMode === 'graphic') {
    return graphicGainsToFilters(state.dsp.graphicGains);
  }
  return workingFilters;
}

function syncWorkingFiltersFromState(): void {
  const resolved = resolveProfileForTabSync(state, tabStatus?.tabUrl);
  workingFilters = resolved.filters.map((f) => ({ ...f }));
  if (selectedNodeIdx >= workingFilters.length) {
    selectedNodeIdx = -1;
  }
}

function commitFilters(immediate = false): void {
  const snapshot = workingFilters.map((f) => ({ ...f }));
  const doSave = () => {
    void patchState((cur) => ({
      ...cur,
      activeFiltersOverride: snapshot,
    })).then((next) => {
      state = next;
      void sendRuntimeMessage({ type: 'APPLY_STATE' });
      renderTopbar();
    });
  };

  if (saveDebounce !== null) {
    clearTimeout(saveDebounce);
    saveDebounce = null;
  }
  if (immediate) doSave();
  else saveDebounce = setTimeout(doSave, 45);
}

// ---- Canvas Graph Renderer (Parametric View) ----

function drawGraph(): void {
  if (state && state.dsp.eqMode === 'graphic') return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = graphWrap.getBoundingClientRect();
  const width = Math.max(300, Math.round(rect.width));
  const height = Math.max(220, Math.round(rect.height));

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const isActive = state ? state.dsp.masterEnabled && !state.dsp.bypass : true;

  // 1. Hairline Log Frequency & dB Grid (-18 to +18 dB)
  const gridFreqs = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
  ctx.font = '10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (const hz of gridFreqs) {
    const x = Math.round(freqToX(hz, width, PAD.left, PAD.right)) + 0.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, PAD.top);
    ctx.lineTo(x, height - PAD.bottom);
    ctx.stroke();

    ctx.fillStyle = 'rgba(140, 148, 163, 0.65)';
    ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), x, height - PAD.bottom + 7);
  }

  const gridDbs = [-18, -12, -6, 0, 6, 12, 18];
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const db of gridDbs) {
    const y = Math.round(dbToY(db, height, PAD.top, PAD.bottom)) + 0.5;
    ctx.strokeStyle = db === 0 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(width - PAD.right, y);
    ctx.stroke();

    ctx.fillStyle = 'rgba(140, 148, 163, 0.65)';
    ctx.fillText(`${db > 0 ? '+' : ''}${db}`, PAD.left - 8, y);
  }

  // 2. Faint Toggleable Live FFT Spectrum behind curve
  if (state?.showFftSpectrum && spectrumBins.length > 1) {
    const usableW = width - PAD.left - PAD.right;
    const baseY = height - PAD.bottom;
    const maxH = height - PAD.top - PAD.bottom;

    ctx.beginPath();
    ctx.moveTo(PAD.left, baseY);
    for (let i = 0; i < spectrumBins.length; i++) {
      const t = i / (spectrumBins.length - 1);
      const x = PAD.left + t * usableW;
      const norm = (spectrumBins[i] ?? 0) / 255;
      const y = baseY - norm * maxH * 0.72;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width - PAD.right, baseY);
    ctx.closePath();

    const specGrad = ctx.createLinearGradient(0, PAD.top, 0, baseY);
    specGrad.addColorStop(0, 'rgba(108, 158, 248, 0.14)');
    specGrad.addColorStop(1, 'rgba(108, 158, 248, 0.015)');
    ctx.fillStyle = specGrad;
    ctx.fill();
  }

  // 3. Composite EQ Curve
  const response = computeCompositeResponseDb(workingFilters, GRAPH_FREQS);
  const zeroY = dbToY(0, height, PAD.top, PAD.bottom);

  ctx.beginPath();
  for (let i = 0; i < GRAPH_FREQS.length; i++) {
    const x = freqToX(GRAPH_FREQS[i]!, width, PAD.left, PAD.right);
    const y = dbToY(response[i]!, height, PAD.top, PAD.bottom);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }

  ctx.save();
  ctx.lineTo(width - PAD.right, zeroY);
  ctx.lineTo(PAD.left, zeroY);
  ctx.closePath();
  ctx.fillStyle = isActive ? 'rgba(108, 158, 248, 0.11)' : 'rgba(150, 160, 175, 0.05)';
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  for (let i = 0; i < GRAPH_FREQS.length; i++) {
    const x = freqToX(GRAPH_FREQS[i]!, width, PAD.left, PAD.right);
    const y = dbToY(response[i]!, height, PAD.top, PAD.bottom);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = isActive ? '#6c9ef8' : 'rgba(160, 170, 185, 0.42)';
  ctx.lineWidth = 2.1;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 4. Parametric Band Nodes (readouts strictly hidden until hover/drag)
  workingFilters.forEach((flt, idx) => {
    const nx = freqToX(flt.frequency, width, PAD.left, PAD.right);
    const ny = dbToY(
      flt.type === 'lowpass' || flt.type === 'highpass' ? 0 : flt.gain,
      height,
      PAD.top,
      PAD.bottom
    );
    const isHot = idx === hoveredNodeIdx || idx === draggingNodeIdx;
    const isSel = idx === selectedNodeIdx;

    if (isHot || isSel) {
      ctx.beginPath();
      ctx.arc(nx, ny, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(108, 158, 248, 0.18)';
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(nx, ny, isHot || isSel ? 5.2 : 4.0, 0, Math.PI * 2);
    ctx.fillStyle = !flt.enabled
      ? '#4b515e'
      : isHot || isSel
        ? '#f3f5f8'
        : isActive
          ? '#6c9ef8'
          : '#7d8594';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#17191e';
    ctx.stroke();
  });

  ctx.restore();
}

function hitTestNode(clientX: number, clientY: number): number {
  const rect = canvas.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;

  let bestIdx = -1;
  let bestDist = 14;

  workingFilters.forEach((flt, idx) => {
    const nx = freqToX(flt.frequency, rect.width, PAD.left, PAD.right);
    const ny = dbToY(
      flt.type === 'lowpass' || flt.type === 'highpass' ? 0 : flt.gain,
      rect.height,
      PAD.top,
      PAD.bottom
    );
    const dist = Math.hypot(mx - nx, my - ny);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

function shortTypeCode(type: FilterType): string {
  switch (type) {
    case 'lowshelf':
      return 'LSC';
    case 'highshelf':
      return 'HSC';
    case 'lowpass':
      return 'LP';
    case 'highpass':
      return 'HP';
    default:
      return 'PK';
  }
}

function updateTooltip(nodeIdx: number): void {
  const flt = workingFilters[nodeIdx];
  if (!flt) {
    tooltip.hidden = true;
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const x = freqToX(flt.frequency, rect.width, PAD.left, PAD.right);
  const y = dbToY(
    flt.type === 'lowpass' || flt.type === 'highpass' ? 0 : flt.gain,
    rect.height,
    PAD.top,
    PAD.bottom
  );

  ttType.textContent = shortTypeCode(flt.type);
  ttFreq.textContent = formatFrequency(flt.frequency);
  ttGain.textContent =
    flt.type === 'lowpass' || flt.type === 'highpass'
      ? 'Cut'
      : `${flt.gain >= 0 ? '+' : ''}${flt.gain.toFixed(1)} dB`;
  ttQ.textContent = `Q ${flt.q.toFixed(2)}`;

  tooltip.style.left = `${Math.max(76, Math.min(rect.width - 76, x))}px`;
  tooltip.style.top = `${Math.max(38, y)}px`;
  tooltip.hidden = false;
}

function syncNodeBar(): void {
  const flt = state?.dsp.eqMode === 'parametric' ? workingFilters[selectedNodeIdx] : undefined;
  if (!flt) {
    nodeBar.hidden = true;
    return;
  }
  nodeBar.hidden = false;
  nbType.value = flt.type;
  nbFreq.value = String(Math.round(flt.frequency));
  const isPass = flt.type === 'lowpass' || flt.type === 'highpass';
  nbGainWrap.hidden = isPass;
  nbGain.value = flt.gain.toFixed(1);
  nbQ.value = flt.q.toFixed(2);
  nbToggle.textContent = flt.enabled ? 'On' : 'Mute';
}

// ---- 10-Band ISO Graphic EQ Renderer ----

function renderGraphicSliders(): void {
  graphicSlidersEl.innerHTML = '';
  GRAPHIC_BAND_FREQUENCIES.forEach((freq, idx) => {
    const gain = state.dsp.graphicGains[idx] ?? 0;

    const col = document.createElement('div');
    col.className = 'geq-col';

    const valEl = document.createElement('span');
    valEl.className = 'geq-val';
    valEl.textContent = `${gain > 0 ? '+' : ''}${gain.toFixed(1)}`;

    const wrap = document.createElement('div');
    wrap.className = 'geq-slider-wrap';

    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'geq-slider';
    input.min = '-15';
    input.max = '15';
    input.step = '0.5';
    input.value = String(gain);
    input.ariaLabel = `${freq} Hz band`;

    input.addEventListener('input', () => {
      const nextVal = Number.parseFloat(input.value);
      valEl.textContent = `${nextVal > 0 ? '+' : ''}${nextVal.toFixed(1)}`;
      const nextGains = [...state.dsp.graphicGains];
      nextGains[idx] = nextVal;
      void updateDsp((d) => ({ ...d, graphicGains: nextGains }));
    });

    input.addEventListener('dblclick', () => {
      input.value = '0';
      valEl.textContent = '0.0';
      const nextGains = [...state.dsp.graphicGains];
      nextGains[idx] = 0;
      void updateDsp((d) => ({ ...d, graphicGains: nextGains }));
    });

    wrap.appendChild(input);

    const freqEl = document.createElement('span');
    freqEl.className = 'geq-freq';
    freqEl.textContent = freq >= 1000 ? `${freq / 1000}k` : String(freq);

    col.append(valEl, wrap, freqEl);
    graphicSlidersEl.appendChild(col);
  });
}

// ---- Canvas Interactions ----

canvas.addEventListener('pointerdown', (e) => {
  if (e.button === 2) {
    const idx = hitTestNode(e.clientX, e.clientY);
    if (idx !== -1) {
      workingFilters.splice(idx, 1);
      selectedNodeIdx = -1;
      hoveredNodeIdx = -1;
      tooltip.hidden = true;
      syncNodeBar();
      drawGraph();
      commitFilters(true);
    }
    return;
  }

  const idx = hitTestNode(e.clientX, e.clientY);
  if (idx !== -1) {
    draggingNodeIdx = idx;
    selectedNodeIdx = idx;
    canvas.setPointerCapture(e.pointerId);
    updateTooltip(idx);
    syncNodeBar();
    drawGraph();
  } else {
    selectedNodeIdx = -1;
    syncNodeBar();
    drawGraph();
  }
});

canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect();

  if (draggingNodeIdx !== -1) {
    const flt = workingFilters[draggingNodeIdx];
    if (!flt) return;
    flt.frequency = Math.round(xToFreq(e.clientX - rect.left, rect.width, PAD.left, PAD.right));
    if (flt.type !== 'lowpass' && flt.type !== 'highpass') {
      flt.gain = Math.round(yToDb(e.clientY - rect.top, rect.height, PAD.top, PAD.bottom) * 10) / 10;
    }
    updateTooltip(draggingNodeIdx);
    syncNodeBar();
    drawGraph();
    commitFilters(false);
    return;
  }

  const hit = hitTestNode(e.clientX, e.clientY);
  if (hit !== hoveredNodeIdx) {
    hoveredNodeIdx = hit;
    canvas.style.cursor = hit !== -1 ? 'grab' : 'crosshair';
    drawGraph();
  }
  if (hit !== -1) updateTooltip(hit);
  else tooltip.hidden = true;
});

canvas.addEventListener('pointerup', (e) => {
  if (draggingNodeIdx !== -1) {
    draggingNodeIdx = -1;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    commitFilters(true);
  }
});

canvas.addEventListener('pointerleave', () => {
  if (draggingNodeIdx === -1) {
    hoveredNodeIdx = -1;
    tooltip.hidden = true;
    drawGraph();
  }
});

canvas.addEventListener('dblclick', (e) => {
  const rect = canvas.getBoundingClientRect();
  const freq = Math.round(xToFreq(e.clientX - rect.left, rect.width, PAD.left, PAD.right));
  const gain = Math.round(yToDb(e.clientY - rect.top, rect.height, PAD.top, PAD.bottom) * 10) / 10;
  workingFilters.push({
    id: `f-${Date.now()}`,
    enabled: true,
    type: 'peaking',
    frequency: freq,
    gain,
    q: 1.41,
  });
  selectedNodeIdx = workingFilters.length - 1;
  syncNodeBar();
  drawGraph();
  commitFilters(true);
});

canvas.addEventListener(
  'wheel',
  (e) => {
    const idx =
      draggingNodeIdx !== -1
        ? draggingNodeIdx
        : hoveredNodeIdx !== -1
          ? hoveredNodeIdx
          : selectedNodeIdx;
    if (idx === -1) return;
    const flt = workingFilters[idx];
    if (!flt) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    flt.q = Math.round(Math.max(0.1, Math.min(18, flt.q * factor)) * 100) / 100;
    updateTooltip(idx);
    syncNodeBar();
    drawGraph();
    commitFilters(false);
  },
  { passive: false }
);

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Node Bar Listeners
nbType.addEventListener('change', () => {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) return;
  flt.type = nbType.value as FilterType;
  syncNodeBar();
  drawGraph();
  commitFilters(true);
});

nbFreq.addEventListener('change', () => {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) return;
  flt.frequency = Math.max(20, Math.min(20000, Number.parseFloat(nbFreq.value) || 1000));
  drawGraph();
  commitFilters(true);
});

nbGain.addEventListener('change', () => {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) return;
  flt.gain = Math.max(-24, Math.min(24, Number.parseFloat(nbGain.value) || 0));
  drawGraph();
  commitFilters(true);
});

nbQ.addEventListener('change', () => {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) return;
  flt.q = Math.max(0.1, Math.min(18, Number.parseFloat(nbQ.value) || 1.41));
  drawGraph();
  commitFilters(true);
});

nbToggle.addEventListener('click', () => {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) return;
  flt.enabled = !flt.enabled;
  syncNodeBar();
  drawGraph();
  commitFilters(true);
});

nbDelete.addEventListener('click', () => {
  if (selectedNodeIdx === -1) return;
  workingFilters.splice(selectedNodeIdx, 1);
  selectedNodeIdx = -1;
  syncNodeBar();
  drawGraph();
  commitFilters(true);
});

// ---- Mode, Slot & Header Controls ----

eqModeGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.mode) return;
  const mode = btn.dataset.mode as EqMode;
  selectedNodeIdx = -1;
  void updateDsp((d) => ({ ...d, eqMode: mode }));
});

abSlotGroup.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.slot) return;
  const targetSlot = btn.dataset.slot as 'A' | 'B';
  if (state.activeSlot === targetSlot) return;

  state = await patchState((cur) => switchAbSlot(cur, targetSlot));
  // Ensure the restored slot's profile is resolved/cached if needed
  await sendRuntimeMessage({ type: 'SELECT_PROFILE', profileId: state.activeProfileId });
  state = await loadState();
  selectedNodeIdx = -1;
  syncWorkingFiltersFromState();
  renderAll();
});

btnFftToggle.addEventListener('click', async () => {
  const next = !state.showFftSpectrum;
  state = await patchState((cur) => ({ ...cur, showFftSpectrum: next }));
  if (!next) spectrumBins = [];
  await sendRuntimeMessage({ type: 'SET_SPECTRUM_SUBSCRIPTION', enabled: next });
  renderEqHeader();
  drawGraph();
});

btnAddBand.addEventListener('click', () => {
  workingFilters.push({
    id: `f-${Date.now()}`,
    enabled: true,
    type: 'peaking',
    frequency: 1000,
    gain: 0,
    q: 1.41,
  });
  selectedNodeIdx = workingFilters.length - 1;
  syncNodeBar();
  drawGraph();
  commitFilters(true);
});

btnResetEq.addEventListener('click', async () => {
  selectedNodeIdx = -1;
  if (state.dsp.eqMode === 'graphic') {
    await updateDsp((d) => ({ ...d, graphicGains: [...DEFAULT_GRAPHIC_GAINS] }));
    renderGraphicSliders();
    return;
  }
  state = await patchState((cur) => ({
    ...cur,
    activeFiltersOverride: null,
  }));
  syncWorkingFiltersFromState();
  syncNodeBar();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

btnSaveCustom.addEventListener('click', async () => {
  const resolved = resolveProfileForTabSync(state, tabStatus?.tabUrl);
  const name = prompt('Save tweaked curve as custom profile:', `${resolved.profile.name} (Custom)`);
  if (!name?.trim()) return;

  const filtersToSave = getEffectiveFiltersForDisplay().map((f) => ({ ...f }));
  const custom: EqProfile = {
    id: `custom-${Date.now()}`,
    name: name.trim(),
    type: resolved.profile.type,
    source: 'Custom',
    preamp: computeAutoPreampDb(filtersToSave),
    filters: filtersToSave,
    eqMode: state.dsp.eqMode,
    graphicGains: state.dsp.eqMode === 'graphic' ? [...state.dsp.graphicGains] : undefined,
    isCustom: true,
  };

  state = await patchState((cur) => ({
    ...cur,
    customProfiles: [custom, ...cur.customProfiles],
    activeProfileId: custom.id,
    activeProfileSnapshot: custom,
    activeFiltersOverride: null,
  }));
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

// ---- Render Sections ----

function renderTopbar(): void {
  const resolved = resolveProfileForTabSync(state, tabStatus?.tabUrl);
  const activeFilters = getEffectiveFiltersForDisplay();
  const preamp = state.dsp.autoPreamp
    ? computeAutoPreampDb(activeFilters)
    : Math.min(0, resolved.profile.preamp);

  powerBtn.setAttribute('aria-pressed', String(state.dsp.masterEnabled));
  bypassBtn.setAttribute('aria-pressed', String(state.dsp.bypass || resolved.autoBypassed));
  profileNameEl.textContent = tabStatus?.resolvedProfileName || resolved.profile.name;

  if (resolved.autoMatchedBy) {
    autoBadge.hidden = false;
    autoBadge.textContent = resolved.autoBypassed
      ? 'Auto-Bypass'
      : resolved.autoMatchedBy === 'site'
        ? 'Auto · Site'
        : 'Auto · Device';
    autoBadge.title = resolved.autoMatchedLabel ?? '';
  } else {
    autoBadge.hidden = true;
  }

  const isModified =
    resolved.autoMatchedBy === null &&
    (state.activeFiltersOverride !== null ||
      (state.dsp.eqMode === 'graphic' && state.dsp.graphicGains.some((g) => Math.abs(g) > 0.01)));
  modifiedBadge.hidden = !isModified;
  btnSaveCustom.hidden = !isModified;

  preampPill.classList.toggle('is-active', preamp < 0);
  preampValEl.textContent = `${preamp.toFixed(1)} dB`;

  volumeSlider.value = String(state.dsp.volume);
  volumeValEl.textContent = `${state.dsp.volume}%`;
}

function renderEqHeader(): void {
  const isGraphic = state.dsp.eqMode === 'graphic';

  eqModeGroup.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.mode === state.dsp.eqMode);
  });
  abSlotGroup.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.slot === state.activeSlot);
  });

  btnFftToggle.setAttribute('aria-pressed', String(state.showFftSpectrum));
  btnFftToggle.hidden = isGraphic;
  btnAddBand.hidden = isGraphic;

  graphWrap.hidden = isGraphic;
  graphicWrap.hidden = !isGraphic;
  if (isGraphic) {
    nodeBar.hidden = true;
    tooltip.hidden = true;
    renderGraphicSliders();
  } else {
    syncNodeBar();
    drawGraph();
  }
}

function renderDspRack(): void {
  const { timePitch, reverb, crossfeed, loudness, balance, limiter, nightMode } = state.dsp;

  // Time & Pitch
  dspTpOn.checked = timePitch.enabled;
  cardTimePitch.classList.toggle('is-open', timePitch.enabled);
  tpSpeed.value = String(timePitch.speed);
  tpSpeedVal.textContent = `${timePitch.speed.toFixed(2)}x`;
  tpTapeLink.checked = timePitch.tapeLink;
  tpPitchRow.classList.toggle('is-disabled', timePitch.tapeLink);
  tpPitch.value = String(timePitch.pitchSemitones);
  tpPitchVal.textContent = `${timePitch.pitchSemitones > 0 ? '+' : ''}${timePitch.pitchSemitones.toFixed(1)} st`;

  // Reverb
  dspReverbOn.checked = reverb.enabled;
  cardReverb.classList.toggle('is-open', reverb.enabled);
  revSpaceGroup.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.space === reverb.space);
  });
  revMix.value = String(reverb.mix);
  revMixVal.textContent = `${Math.round(reverb.mix)}%`;
  revDecay.value = String(reverb.decaySec);
  revDecayVal.textContent = `${reverb.decaySec.toFixed(1)} s`;
  revTone.value = String(reverb.toneHz);
  revToneVal.textContent = formatFrequency(reverb.toneHz);

  // Crossfeed
  dspCrossfeedOn.checked = crossfeed.enabled;
  cardCrossfeed.classList.toggle('is-open', crossfeed.enabled);
  cfPresetGroup.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.preset === crossfeed.preset);
  });
  const depthPct = Math.round(crossfeed.depth * 100);
  cfDepth.value = String(depthPct);
  cfDepthVal.textContent = `${depthPct}%`;
  cfCutoff.value = String(crossfeed.cutoffHz);
  cfCutoffVal.textContent = `${crossfeed.cutoffHz} Hz`;

  // ISO 226 Loudness
  dspLoudnessOn.checked = loudness.enabled;
  cardLoudness.classList.toggle('is-open', loudness.enabled);
  const loudPct = Math.round(loudness.strength * 100);
  loudnessStrength.value = String(loudPct);
  loudnessStrengthVal.textContent = `${loudPct}%`;
  const comp = computeIso226Compensation(state.dsp.volume, loudness.strength);
  loudnessLiveHint.textContent =
    state.dsp.volume < 100
      ? `Active at ${state.dsp.volume}% vol: Bass +${comp.bassBoostDb.toFixed(1)} dB · Treble +${comp.trebleBoostDb.toFixed(1)} dB`
      : 'Standby until volume is below 100%.';

  // Balance & Mono
  dspBalanceOn.checked = balance.enabled;
  cardBalance.classList.toggle('is-open', balance.enabled);
  const panPct = Math.round(balance.pan * 100);
  balPan.value = String(panPct);
  balPanVal.textContent = panPct === 0 ? 'C' : panPct < 0 ? `L ${Math.abs(panPct)}%` : `R ${panPct}%`;
  balLeft.value = String(Math.round(balance.leftGain * 100));
  balLeftVal.textContent = `${Math.round(balance.leftGain * 100)}%`;
  balRight.value = String(Math.round(balance.rightGain * 100));
  balRightVal.textContent = `${Math.round(balance.rightGain * 100)}%`;
  balMono.checked = balance.mono;

  // Limiter & Night Mode (card collapses cleanly when both are off)
  const dynamicsOpen = limiter.enabled || nightMode.enabled;
  dspDynamicsOn.checked = dynamicsOpen;
  cardDynamics.classList.toggle('is-open', dynamicsOpen);
  dspLimiterOn.checked = limiter.enabled;
  limThreshRow.classList.toggle('is-disabled', !limiter.enabled);
  limThresh.value = String(limiter.thresholdDb);
  limThreshVal.textContent = `${limiter.thresholdDb.toFixed(1)} dB`;
  dspNightOn.checked = nightMode.enabled;
  nightStrengthRow.classList.toggle('is-disabled', !nightMode.enabled);
  const nightPct = Math.round(nightMode.strength * 100);
  nightStrength.value = String(nightPct);
  nightStrengthVal.textContent = `${nightPct}%`;
}

function renderDbMeta(): void {
  const countStr = dbMeta.modelCount.toLocaleString();
  if (dbMeta.lastUpdated) {
    const dateStr = new Date(dbMeta.lastUpdated).toLocaleDateString();
    dbMetaText.textContent = `${countStr} models · Updated ${dateStr}`;
  } else {
    dbMetaText.textContent = `${countStr} models`;
  }
}

function renderLibrary(): void {
  const results = searchCatalog({
    query: libSearch.value,
    category: libCategory === 'fav' ? 'all' : libCategory,
    favorites: state.favorites,
    recentIds: state.recentIds,
    customProfiles: state.customProfiles,
    indexEntries,
    limit: 150,
  }).filter((r) => (libCategory === 'fav' ? r.isFavorite : true));

  const activeId = tabStatus?.resolvedProfileId ?? state.activeProfileId;
  libList.innerHTML = '';

  if (results.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No models match your filter.';
    libList.appendChild(empty);
    return;
  }

  for (const entry of results) {
    const row = document.createElement('div');
    row.className = `lib-row${entry.item.id === activeId ? ' is-active' : ''}`;

    const main = document.createElement('div');
    main.className = 'lib-row-main';

    const nameEl = document.createElement('span');
    nameEl.className = 'lib-row-name';
    nameEl.textContent = entry.item.name;

    const metaEl = document.createElement('span');
    metaEl.className = 'lib-row-meta';
    if (!entry.item.isUtility) {
      const tag = document.createElement('span');
      tag.className = 'type-tag';
      tag.textContent =
        entry.item.type === 'over-ear'
          ? 'Over-Ear'
          : entry.item.type === 'tws'
            ? 'TWS'
            : 'IEM';
      metaEl.appendChild(tag);
    }
    const srcEl = document.createElement('span');
    srcEl.textContent = entry.item.source;
    metaEl.appendChild(srcEl);

    main.append(nameEl, metaEl);

    const star = document.createElement('button');
    star.type = 'button';
    star.className = `star-btn${entry.isFavorite ? ' is-fav' : ''}`;
    star.textContent = entry.isFavorite ? '★' : '☆';
    star.title = entry.isFavorite ? 'Unpin favorite' : 'Pin to popup top';
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      void toggleFavorite(entry.item.id);
    });

    row.append(main, star);

    if (entry.item.isCustom) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.textContent = '×';
      del.title = 'Delete custom profile';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        void deleteCustomProfile(entry.item.id);
      });
      row.appendChild(del);
    }

    row.addEventListener('click', () => {
      void selectProfile(entry.item.id, entry.item.name);
    });

    libList.appendChild(row);
  }
}

function populateRuleProfileSelects(): void {
  const favSet = new Set(state.favorites);
  // Show Auto-Bypass, favorites, custom profiles, starter/utility presets, and recents for snappy dropdowns
  const catalog = buildCatalog(state.customProfiles, indexEntries);
  const relevant = catalog.filter(
    (item) =>
      favSet.has(item.id) ||
      item.isCustom ||
      item.isStarter ||
      item.isUtility ||
      state.recentIds.includes(item.id) ||
      item.id === state.activeProfileId
  );

  relevant.sort((a, b) => {
    const af = favSet.has(a.id) ? 0 : 1;
    const bf = favSet.has(b.id) ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name);
  });

  const fillSelect = (select: HTMLSelectElement, includeAutoBypass: boolean) => {
    const prev = select.value;
    select.innerHTML = '';
    if (includeAutoBypass) {
      const bypassOpt = document.createElement('option');
      bypassOpt.value = AUTO_BYPASS_PROFILE_ID;
      bypassOpt.textContent = 'Auto-Bypass (Original Audio)';
      select.appendChild(bypassOpt);
    }
    for (const item of relevant) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = `${favSet.has(item.id) ? '★ ' : ''}${item.name}`;
      select.appendChild(opt);
    }
    if (prev && Array.from(select.options).some((o) => o.value === prev)) {
      select.value = prev;
    }
  };

  fillSelect(siteProfileSelect, true);
  fillSelect(deviceProfileSelect, false);
}

function lookupLabelForRule(profileId: string): string {
  if (profileId === AUTO_BYPASS_PROFILE_ID) return 'Auto-Bypass';
  const catalog = buildCatalog(state.customProfiles, indexEntries);
  return catalog.find((c) => c.id === profileId)?.name ?? profileId;
}

function renderRules(): void {
  populateRuleProfileSelects();

  // Site rules
  siteRulesList.innerHTML = '';
  if (state.siteRules.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No per-site rules yet (e.g. youtube.com → Vocal Clarity, meet.google.com → Auto-Bypass).';
    siteRulesList.appendChild(empty);
  } else {
    for (const rule of state.siteRules) {
      const row = document.createElement('div');
      row.className = 'rule-item';

      const info = document.createElement('div');
      info.className = 'rule-info';
      const pat = document.createElement('span');
      pat.className = 'rule-pattern';
      pat.textContent = rule.pattern;
      const arr = document.createElement('span');
      arr.className = 'rule-arrow';
      arr.textContent = '→';
      const tgt = document.createElement('span');
      tgt.className = 'rule-target';
      tgt.textContent = lookupLabelForRule(rule.profileId);
      info.append(pat, arr, tgt);

      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'switch switch-sm';
      const toggleInput = document.createElement('input');
      toggleInput.type = 'checkbox';
      toggleInput.checked = rule.enabled;
      toggleInput.addEventListener('change', () => {
        void patchState((cur) => ({
          ...cur,
          siteRules: cur.siteRules.map((r) =>
            r.id === rule.id ? { ...r, enabled: toggleInput.checked } : r
          ),
        })).then((next) => {
          state = next;
          void sendRuntimeMessage({ type: 'APPLY_STATE' });
        });
      });
      const track = document.createElement('span');
      track.className = 'switch-track';
      toggleLabel.append(toggleInput, track);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'del-btn';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => {
        void patchState((cur) => ({
          ...cur,
          siteRules: cur.siteRules.filter((r) => r.id !== rule.id),
        })).then((next) => {
          state = next;
          renderRules();
          void sendRuntimeMessage({ type: 'APPLY_STATE' });
        });
      });

      row.append(info, toggleLabel, delBtn);
      siteRulesList.appendChild(row);
    }
  }

  // Opt-In Output Device Auto-Switching
  optinDeviceSwitch.checked = state.deviceAutoSwitchEnabled;
  deviceOptinBody.hidden = !state.deviceAutoSwitchEnabled;

  deviceRulesList.innerHTML = '';
  if (state.deviceRules.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No device rules yet. Click "Scan Outputs" or type an output device name.';
    deviceRulesList.appendChild(empty);
  } else {
    for (const rule of state.deviceRules) {
      const row = document.createElement('div');
      row.className = 'rule-item';

      const info = document.createElement('div');
      info.className = 'rule-info';
      const pat = document.createElement('span');
      pat.className = 'rule-pattern';
      pat.textContent = rule.deviceMatch;
      const arr = document.createElement('span');
      arr.className = 'rule-arrow';
      arr.textContent = '→';
      const tgt = document.createElement('span');
      tgt.className = 'rule-target';
      tgt.textContent = lookupLabelForRule(rule.profileId);
      info.append(pat, arr, tgt);

      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'switch switch-sm';
      const toggleInput = document.createElement('input');
      toggleInput.type = 'checkbox';
      toggleInput.checked = rule.enabled;
      toggleInput.addEventListener('change', () => {
        void patchState((cur) => ({
          ...cur,
          deviceRules: cur.deviceRules.map((r) =>
            r.id === rule.id ? { ...r, enabled: toggleInput.checked } : r
          ),
        })).then((next) => {
          state = next;
          void sendRuntimeMessage({ type: 'APPLY_STATE' });
        });
      });
      const track = document.createElement('span');
      track.className = 'switch-track';
      toggleLabel.append(toggleInput, track);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'del-btn';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => {
        void patchState((cur) => ({
          ...cur,
          deviceRules: cur.deviceRules.filter((r) => r.id !== rule.id),
        })).then((next) => {
          state = next;
          renderRules();
          void sendRuntimeMessage({ type: 'APPLY_STATE' });
        });
      });

      row.append(info, toggleLabel, delBtn);
      deviceRulesList.appendChild(row);
    }
  }
}

function renderAll(): void {
  renderTopbar();
  renderEqHeader();
  renderDspRack();
  renderDbMeta();
  renderLibrary();
  renderRules();
}

// ---- Actions ----

async function selectProfile(profileId: string, displayName?: string): Promise<void> {
  libStatus.hidden = false;
  libStatus.textContent = `Loading ${displayName ?? profileId}…`;

  const res = await sendRuntimeMessage<SelectProfileResponse>({
    type: 'SELECT_PROFILE',
    profileId,
  });

  state = await loadState();
  if (res?.status) tabStatus = res.status;

  if (res?.ok) {
    libStatus.textContent = res.fetchedOnline
      ? `Downloaded & cached "${displayName ?? profileId}" from AutoEq.`
      : `Applied "${displayName ?? profileId}".`;
    setTimeout(() => {
      libStatus.hidden = true;
    }, 2500);
  } else {
    libStatus.textContent = res?.error ?? 'Failed to load profile.';
  }

  selectedNodeIdx = -1;
  syncWorkingFiltersFromState();
  renderAll();
}

async function toggleFavorite(profileId: string): Promise<void> {
  state = await patchState((cur) => ({
    ...cur,
    favorites: cur.favorites.includes(profileId)
      ? cur.favorites.filter((id) => id !== profileId)
      : [profileId, ...cur.favorites],
  }));
  renderLibrary();
  renderRules();
}

async function deleteCustomProfile(profileId: string): Promise<void> {
  state = await patchState((cur) => ({
    ...cur,
    customProfiles: cur.customProfiles.filter((p) => p.id !== profileId),
    favorites: cur.favorites.filter((id) => id !== profileId),
    activeProfileId: cur.activeProfileId === profileId ? 'flat' : cur.activeProfileId,
    activeProfileSnapshot:
      cur.activeProfileSnapshot?.id === profileId ? null : cur.activeProfileSnapshot,
  }));
  syncWorkingFiltersFromState();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
}

async function updateDsp(
  updater: (dsp: PersistedState['dsp']) => PersistedState['dsp']
): Promise<void> {
  state = await patchState((cur) => ({
    ...cur,
    dsp: updater(cur.dsp),
  }));
  renderTopbar();
  renderEqHeader();
  renderDspRack();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
}

// ---- Topbar & DSP Rack Event Wiring ----

powerBtn.addEventListener('click', () => {
  void updateDsp((d) => ({ ...d, masterEnabled: !d.masterEnabled }));
});

bypassBtn.addEventListener('click', () => {
  void updateDsp((d) => ({ ...d, bypass: !d.bypass }));
});

volumeSlider.addEventListener('input', () => {
  const vol = Number.parseInt(volumeSlider.value, 10);
  volumeValEl.textContent = `${vol}%`;
  void updateDsp((d) => ({ ...d, volume: vol }));
});

// Time & Pitch
dspTpOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, timePitch: { ...d.timePitch, enabled: dspTpOn.checked } }));
});

tpSpeed.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    timePitch: { ...d.timePitch, speed: Number.parseFloat(tpSpeed.value) },
  }));
});

tpTapeLink.addEventListener('change', () => {
  void updateDsp((d) => ({
    ...d,
    timePitch: {
      ...d.timePitch,
      tapeLink: tpTapeLink.checked,
      pitchSemitones: tpTapeLink.checked ? 0 : d.timePitch.pitchSemitones,
    },
  }));
});

tpPitch.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    timePitch: { ...d.timePitch, pitchSemitones: Number.parseFloat(tpPitch.value) },
  }));
});

// Reverb
dspReverbOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, reverb: { ...d.reverb, enabled: dspReverbOn.checked } }));
});

revSpaceGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.space) return;
  const space = btn.dataset.space as ReverbSpace;
  void updateDsp((d) => ({ ...d, reverb: { ...d.reverb, space } }));
});

revMix.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    reverb: { ...d.reverb, mix: Number.parseInt(revMix.value, 10) },
  }));
});

revDecay.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    reverb: { ...d.reverb, decaySec: Number.parseFloat(revDecay.value) },
  }));
});

revTone.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    reverb: { ...d.reverb, toneHz: Number.parseInt(revTone.value, 10) },
  }));
});

// BS2B Crossfeed
dspCrossfeedOn.addEventListener('change', () => {
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, enabled: dspCrossfeedOn.checked },
  }));
});

cfPresetGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.preset) return;
  const preset = btn.dataset.preset as CrossfeedPreset;
  const presetMap: Record<CrossfeedPreset, { depth: number; cutoffHz: number }> = {
    default: { depth: 0.5, cutoffHz: 700 },
    cmoy: { depth: 0.7, cutoffHz: 700 },
    jmeier: { depth: 0.3, cutoffHz: 650 },
  };
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset, ...presetMap[preset] },
  }));
});

cfDepth.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset: 'default', depth: Number.parseInt(cfDepth.value, 10) / 100 },
  }));
});

cfCutoff.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset: 'default', cutoffHz: Number.parseInt(cfCutoff.value, 10) },
  }));
});

// ISO 226 Loudness
dspLoudnessOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, loudness: { ...d.loudness, enabled: dspLoudnessOn.checked } }));
});

loudnessStrength.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    loudness: { ...d.loudness, strength: Number.parseInt(loudnessStrength.value, 10) / 100 },
  }));
});

// Balance & Mono
dspBalanceOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, balance: { ...d.balance, enabled: dspBalanceOn.checked } }));
});

balPan.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    balance: { ...d.balance, pan: Number.parseInt(balPan.value, 10) / 100 },
  }));
});

balLeft.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    balance: { ...d.balance, leftGain: Number.parseInt(balLeft.value, 10) / 100 },
  }));
});

balRight.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    balance: { ...d.balance, rightGain: Number.parseInt(balRight.value, 10) / 100 },
  }));
});

balMono.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, balance: { ...d.balance, mono: balMono.checked } }));
});

// Limiter & Night Mode card
dspDynamicsOn.addEventListener('change', () => {
  const on = dspDynamicsOn.checked;
  void updateDsp((d) => ({
    ...d,
    limiter: { ...d.limiter, enabled: on },
    nightMode: { ...d.nightMode, enabled: on ? d.nightMode.enabled : false },
  }));
});

dspLimiterOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, limiter: { ...d.limiter, enabled: dspLimiterOn.checked } }));
});

limThresh.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    limiter: { ...d.limiter, thresholdDb: Number.parseFloat(limThresh.value) },
  }));
});

dspNightOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, nightMode: { ...d.nightMode, enabled: dspNightOn.checked } }));
});

nightStrength.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    nightMode: { ...d.nightMode, strength: Number.parseInt(nightStrength.value, 10) / 100 },
  }));
});

// ---- Section 3: Tabs, Live Database Update, Import/Dropzone, Rules ----

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    tabBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
    paneLibrary.hidden = tab !== 'library';
    paneImport.hidden = tab !== 'import';
    paneRules.hidden = tab !== 'rules';
    dbMetaWrap.hidden = tab !== 'library';
  });
});

libSearch.addEventListener('input', () => renderLibrary());

libCatChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    libCatChips.forEach((c) => c.classList.toggle('is-active', c === chip));
    libCategory = (chip.dataset.cat as DeviceCategory | 'all' | 'fav') ?? 'all';
    renderLibrary();
  });
});

btnUpdateDb.addEventListener('click', async () => {
  btnUpdateDb.disabled = true;
  btnUpdateDb.textContent = 'Updating…';
  libStatus.hidden = false;
  libStatus.textContent = 'Fetching latest AutoEq INDEX.md from GitHub…';

  const res = await sendRuntimeMessage<UpdateDbResponse>({ type: 'UPDATE_AUTOEQ_DB' });
  btnUpdateDb.disabled = false;
  btnUpdateDb.textContent = '↻ Update';

  if (res?.ok) {
    dbMeta = res.meta;
    indexEntries = await getAutoEqIndex();
    renderDbMeta();
    renderLibrary();
    libStatus.textContent = `Updated AutoEq index: ${dbMeta.modelCount.toLocaleString()} models ready.`;
    setTimeout(() => {
      libStatus.hidden = true;
    }, 3000);
  } else {
    libStatus.textContent = res?.error ?? 'Unable to update database (offline?).';
  }
});

// Universal .txt Import + Drag-and-Drop Zone
function previewImportText(): void {
  const text = impText.value.trim();
  if (!text) {
    impStatus.textContent = 'Paste or drop a .txt file to preview';
    return;
  }
  const parsed = parseAutoEqText(text);
  if (parsed.format === 'graphic' && parsed.graphicGains) {
    impStatus.textContent = `Wavelet GraphicEQ detected → resampled to 10 ISO bands · Auto-Preamp ${parsed.preamp.toFixed(1)} dB`;
  } else if (parsed.format === 'parametric') {
    const autoPre = computeAutoPreampDb(parsed.filters);
    impStatus.textContent = `ParametricEQ detected: ${parsed.filters.length} filters · Auto-Preamp ${autoPre.toFixed(1)} dB`;
  } else {
    impStatus.textContent = 'No valid EqualizerAPO or Wavelet GraphicEQ lines found';
  }
}

impText.addEventListener('input', previewImportText);

importDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  importDropzone.classList.add('is-dragover');
});
importDropzone.addEventListener('dragleave', () => {
  importDropzone.classList.remove('is-dragover');
});
importDropzone.addEventListener('drop', async (e) => {
  e.preventDefault();
  importDropzone.classList.remove('is-dragover');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  impText.value = await file.text();
  if (!impName.value.trim()) {
    impName.value = file.name.replace(/\.(txt|eq)$/i, '').replace(/\s*(ParametricEQ|GraphicEQ)$/i, '');
  }
  previewImportText();
});

btnImportApo.addEventListener('click', async () => {
  const parsed = parseAutoEqText(impText.value);
  if (parsed.filters.length === 0) {
    impStatus.textContent = 'Please paste or drop a valid ParametricEQ.txt or Wavelet GraphicEQ.txt.';
    return;
  }

  const name = impName.value.trim() || `Custom Profile ${state.customProfiles.length + 1}`;
  const isWavelet = parsed.format === 'graphic' && parsed.graphicGains;
  const profile: EqProfile = {
    id: `custom-${Date.now()}`,
    name,
    type: impType.value as DeviceCategory,
    source: isWavelet ? 'Wavelet (.txt)' : 'Imported (.txt)',
    preamp: parsed.preamp < 0 ? parsed.preamp : computeAutoPreampDb(parsed.filters),
    filters: parsed.filters,
    eqMode: isWavelet ? 'graphic' : 'parametric',
    graphicGains: isWavelet ? parsed.graphicGains : undefined,
    isCustom: true,
  };

  state = await patchState((cur) => ({
    ...cur,
    customProfiles: [profile, ...cur.customProfiles],
    activeProfileId: profile.id,
    activeProfileSnapshot: profile,
    activeFiltersOverride: null,
    dsp: {
      ...cur.dsp,
      eqMode: isWavelet ? 'graphic' : 'parametric',
      graphicGains: isWavelet && parsed.graphicGains ? [...parsed.graphicGains] : cur.dsp.graphicGains,
    },
  }));

  impName.value = '';
  impText.value = '';
  impStatus.textContent = `Imported "${profile.name}" and activated.`;
  syncWorkingFiltersFromState();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

btnCopyApo.addEventListener('click', async () => {
  const filters = getEffectiveFiltersForDisplay();
  const preamp = computeAutoPreampDb(filters);
  await navigator.clipboard.writeText(formatAutoEqText(preamp, filters));
  impStatus.textContent = 'Copied active profile as EqualizerAPO .txt.';
});

btnExportJson.addEventListener('click', () => {
  const bundle = createExportBundle(state);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `autoeq-studio-config-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

inputImportJson.addEventListener('change', async () => {
  const file = inputImportJson.files?.[0];
  if (!file) return;
  try {
    const imported = parseExportBundle(await file.text());
    state = await patchState((cur) => ({
      ...cur,
      ...imported,
      customProfiles: imported.customProfiles ?? cur.customProfiles,
      favorites: imported.favorites ?? cur.favorites,
      siteRules: imported.siteRules ?? cur.siteRules,
      deviceAutoSwitchEnabled: imported.deviceAutoSwitchEnabled ?? cur.deviceAutoSwitchEnabled,
      deviceRules: imported.deviceRules ?? cur.deviceRules,
      dsp: imported.dsp ?? cur.dsp,
    }));
    syncWorkingFiltersFromState();
    renderAll();
    impStatus.textContent = 'Imported JSON configuration successfully.';
    await sendRuntimeMessage({ type: 'APPLY_STATE' });
  } catch (err) {
    impStatus.textContent = err instanceof Error ? err.message : 'Invalid JSON config file.';
  } finally {
    inputImportJson.value = '';
  }
});

// Site Rules
btnAddSiteRule.addEventListener('click', async () => {
  const pattern = sitePatternInput.value.trim();
  const profileId = siteProfileSelect.value;
  if (!pattern || !profileId) return;

  state = await patchState((cur) => ({
    ...cur,
    siteRules: [...cur.siteRules, { id: `sr-${Date.now()}`, pattern, profileId, enabled: true }],
  }));
  sitePatternInput.value = '';
  renderRules();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

// Opt-In Output Device Auto-Switching (ZERO permission calls until user explicitly toggles ON)
async function scanOutputDevices(requestPermissionIfEmpty: boolean): Promise<void> {
  if (!state.deviceAutoSwitchEnabled) return;
  if (!navigator.mediaDevices?.enumerateDevices) {
    deviceStatusEl.textContent = 'Audio output enumeration unavailable in this browser.';
    return;
  }

  try {
    let devices = await navigator.mediaDevices.enumerateDevices();
    let outputs = devices.filter((d) => d.kind === 'audiooutput' && d.label);

    if (outputs.length === 0 && requestPermissionIfEmpty && navigator.mediaDevices.getUserMedia) {
      try {
        const temp = await navigator.mediaDevices.getUserMedia({ audio: true });
        temp.getTracks().forEach((t) => t.stop());
        devices = await navigator.mediaDevices.enumerateDevices();
        outputs = devices.filter((d) => d.kind === 'audiooutput' && d.label);
      } catch {
        // User declined — manual substring rules still work
      }
    }

    detectedDevicesList.innerHTML = '';
    const seen = new Set<string>();
    for (const dev of outputs) {
      if (seen.has(dev.label)) continue;
      seen.add(dev.label);
      const opt = document.createElement('option');
      opt.value = dev.label;
      detectedDevicesList.appendChild(opt);
    }

    const activeOut =
      outputs.find((d) => d.deviceId === 'default') ??
      outputs.find((d) => d.deviceId === 'communications') ??
      outputs[0];

    if (activeOut?.label) {
      deviceStatusEl.textContent = `Active output: ${activeOut.label}`;
      await sendRuntimeMessage({ type: 'REPORT_OUTPUT_DEVICE', deviceLabel: activeOut.label });
    } else if (state.lastOutputDeviceLabel) {
      deviceStatusEl.textContent = `Last detected output: ${state.lastOutputDeviceLabel}`;
    } else {
      deviceStatusEl.textContent = 'Click "Scan Outputs" to detect system audio devices.';
    }
  } catch {
    deviceStatusEl.textContent = 'Unable to read audio outputs.';
  }
}

function attachDeviceChangeListener(): void {
  if (deviceListenerAttached || !navigator.mediaDevices?.addEventListener) return;
  deviceListenerAttached = true;
  navigator.mediaDevices.addEventListener('devicechange', () => {
    if (state?.deviceAutoSwitchEnabled) {
      void scanOutputDevices(false);
    }
  });
}

optinDeviceSwitch.addEventListener('change', async () => {
  const enabled = optinDeviceSwitch.checked;
  state = await patchState((cur) => ({ ...cur, deviceAutoSwitchEnabled: enabled }));
  renderRules();
  if (enabled) {
    attachDeviceChangeListener();
    await scanOutputDevices(false);
  }
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

btnRefreshDevices.addEventListener('click', () => {
  void scanOutputDevices(true);
});

btnAddDeviceRule.addEventListener('click', async () => {
  const deviceMatch = deviceMatchInput.value.trim();
  const profileId = deviceProfileSelect.value;
  if (!deviceMatch || !profileId) return;

  state = await patchState((cur) => ({
    ...cur,
    deviceRules: [...cur.deviceRules, { id: `dr-${Date.now()}`, deviceMatch, profileId, enabled: true }],
  }));
  deviceMatchInput.value = '';
  renderRules();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

// ---- Live Spectrum & Clip Events ----

ext.runtime.onMessage.addListener((message: RuntimeMessage) => {
  if (message.type === 'AUDIO_SPECTRUM_FRAME' && state?.showFftSpectrum) {
    spectrumBins = message.bins;
    drawGraph();
  } else if (message.type === 'AUDIO_CLIP_EVENT' && message.event.clipping) {
    clipPill.hidden = false;
    if (clipTimer !== null) clearTimeout(clipTimer);
    clipTimer = setTimeout(() => {
      clipPill.hidden = true;
    }, 1500);
  }
});

window.addEventListener('keydown', (e) => {
  if (selectedNodeIdx === -1 || state?.dsp.eqMode !== 'parametric') return;
  const tag = (document.activeElement?.tagName ?? '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    workingFilters.splice(selectedNodeIdx, 1);
    selectedNodeIdx = -1;
    syncNodeBar();
    drawGraph();
    commitFilters(true);
  }
});

window.addEventListener('resize', () => drawGraph());

window.addEventListener('beforeunload', () => {
  void sendRuntimeMessage({ type: 'SET_SPECTRUM_SUBSCRIPTION', enabled: false });
});

subscribeStateChanges((next) => {
  state = next;
  if (draggingNodeIdx === -1) {
    syncWorkingFiltersFromState();
  }
  renderAll();
});

async function init(): Promise<void> {
  const [loadedState, entries, meta, status] = await Promise.all([
    loadState(),
    getAutoEqIndex(),
    getAutoEqDbMeta(),
    sendRuntimeMessage<ActiveTabStatus>({ type: 'GET_STATUS' }),
  ]);

  state = loadedState;
  indexEntries = entries;
  dbMeta = meta;
  tabStatus = status ?? null;

  syncWorkingFiltersFromState();
  renderAll();

  // Only attach devicechange listener if the user explicitly opted in
  if (state.deviceAutoSwitchEnabled) {
    attachDeviceChangeListener();
    void scanOutputDevices(false);
  }

  void sendRuntimeMessage({
    type: 'SET_SPECTRUM_SUBSCRIPTION',
    enabled: state.showFftSpectrum,
  });
}

void init();
