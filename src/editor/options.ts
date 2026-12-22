import type { ActiveTabStatus, RuntimeMessage } from '../capture/messages';
import { resolveProfileForTab } from '../capture/profile-resolver';
import { findProfileById, getAllProfiles, searchProfiles } from '../data/catalog';
import { formatAutoEqText, parseAutoEqText } from '../dsp/autoeq-parser';
import {
  computeAutoPreampDb,
  computeCompositeResponseDb,
  computeIso226Compensation,
  generateLogFrequencies,
} from '../dsp/biquad-math';
import type {
  CrossfeedPreset,
  DeviceCategory,
  EqFilter,
  EqProfile,
  FilterType,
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
  createExportBundle,
  loadState,
  parseExportBundle,
  patchState,
  subscribeStateChanges,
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
const nbGain = document.getElementById('nb-gain') as HTMLInputElement;
const nbQ = document.getElementById('nb-q') as HTMLInputElement;
const nbToggle = document.getElementById('nb-toggle') as HTMLButtonElement;
const nbDelete = document.getElementById('nb-delete') as HTMLButtonElement;

// DSP Rack elements
const cardCrossfeed = document.getElementById('card-crossfeed') as HTMLElement;
const dspCrossfeedOn = document.getElementById('dsp-crossfeed-on') as HTMLInputElement;
const cfPresetGroup = document.getElementById('cf-preset-group') as HTMLDivElement;
const cfFeed = document.getElementById('cf-feed') as HTMLInputElement;
const cfFeedVal = document.getElementById('cf-feed-val') as HTMLSpanElement;
const cfCutoff = document.getElementById('cf-cutoff') as HTMLInputElement;
const cfCutoffVal = document.getElementById('cf-cutoff-val') as HTMLSpanElement;

const cardLoudness = document.getElementById('card-loudness') as HTMLElement;
const dspLoudnessOn = document.getElementById('dsp-loudness-on') as HTMLInputElement;
const loudnessStrength = document.getElementById('loudness-strength') as HTMLInputElement;
const loudnessStrengthVal = document.getElementById('loudness-strength-val') as HTMLSpanElement;
const loudnessLiveHint = document.getElementById('loudness-live-hint') as HTMLDivElement;

const cardNight = document.getElementById('card-night') as HTMLElement;
const dspNightOn = document.getElementById('dsp-night-on') as HTMLInputElement;
const nightStrength = document.getElementById('night-strength') as HTMLInputElement;
const nightStrengthVal = document.getElementById('night-strength-val') as HTMLSpanElement;

const cardBalance = document.getElementById('card-balance') as HTMLElement;
const dspBalanceOn = document.getElementById('dsp-balance-on') as HTMLInputElement;
const balPan = document.getElementById('bal-pan') as HTMLInputElement;
const balPanVal = document.getElementById('bal-pan-val') as HTMLSpanElement;
const balLeft = document.getElementById('bal-left') as HTMLInputElement;
const balLeftVal = document.getElementById('bal-left-val') as HTMLSpanElement;
const balRight = document.getElementById('bal-right') as HTMLInputElement;
const balRightVal = document.getElementById('bal-right-val') as HTMLSpanElement;
const balMono = document.getElementById('bal-mono') as HTMLInputElement;

const cardLimiter = document.getElementById('card-limiter') as HTMLElement;
const dspLimiterOn = document.getElementById('dsp-limiter-on') as HTMLInputElement;
const limThresh = document.getElementById('lim-thresh') as HTMLInputElement;
const limThreshVal = document.getElementById('lim-thresh-val') as HTMLSpanElement;

// Section 3 elements
const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
const paneLibrary = document.getElementById('pane-library') as HTMLDivElement;
const paneImport = document.getElementById('pane-import') as HTMLDivElement;
const paneRules = document.getElementById('pane-rules') as HTMLDivElement;
const libCountEl = document.getElementById('lib-count') as HTMLSpanElement;

const libSearch = document.getElementById('lib-search') as HTMLInputElement;
const libCatChips = Array.from(document.querySelectorAll<HTMLButtonElement>('#lib-cat-chips .chip'));
const libList = document.getElementById('lib-list') as HTMLDivElement;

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

const btnRefreshDevices = document.getElementById('btn-refresh-devices') as HTMLButtonElement;
const deviceStatusEl = document.getElementById('device-status') as HTMLDivElement;
const deviceMatchInput = document.getElementById('device-match') as HTMLInputElement;
const detectedDevicesList = document.getElementById('detected-devices') as HTMLDataListElement;
const deviceProfileSelect = document.getElementById('device-profile') as HTMLSelectElement;
const btnAddDeviceRule = document.getElementById('btn-add-device-rule') as HTMLButtonElement;
const deviceRulesList = document.getElementById('device-rules-list') as HTMLDivElement;

// ---- State ----
let state: PersistedState;
let tabStatus: ActiveTabStatus | null = null;
let spectrumBins: number[] = [];
let libCategory: DeviceCategory | 'all' | 'fav' = 'all';

// Graph interaction state
const PAD = { left: 42, right: 18, top: 20, bottom: 26 };
const GRAPH_FREQS = generateLogFrequencies(260, MIN_FREQ, MAX_FREQ);
let hoveredNodeIdx = -1;
let selectedNodeIdx = -1;
let draggingNodeIdx = -1;
let clipTimer: ReturnType<typeof setTimeout> | null = null;
let saveDebounce: ReturnType<typeof setTimeout> | null = null;
let workingFilters: EqFilter[] = [];

function getActiveFilters(): EqFilter[] {
  return workingFilters;
}

function syncWorkingFiltersFromState(): void {
  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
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
  if (immediate) {
    doSave();
  } else {
    saveDebounce = setTimeout(doSave, 45);
  }
}

// ---- Canvas Rendering ----

function drawGraph(): void {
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

  // 1. Subtle Grid Lines
  const gridFreqs = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
  ctx.font = '10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (const hz of gridFreqs) {
    const x = Math.round(freqToX(hz, width, PAD.left, PAD.right)) + 0.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, PAD.top);
    ctx.lineTo(x, height - PAD.bottom);
    ctx.stroke();

    ctx.fillStyle = 'rgba(140, 148, 163, 0.65)';
    ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), x, height - PAD.bottom + 7);
  }

  const gridDbs = [-12, -6, 0, 6, 12];
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const db of gridDbs) {
    const y = Math.round(dbToY(db, height, PAD.top, PAD.bottom)) + 0.5;
    ctx.strokeStyle = db === 0 ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(width - PAD.right, y);
    ctx.stroke();

    ctx.fillStyle = 'rgba(140, 148, 163, 0.65)';
    ctx.fillText(`${db > 0 ? '+' : ''}${db}`, PAD.left - 8, y);
  }

  // 2. Live FFT Spectrum (subtle behind the curve)
  if (spectrumBins.length > 1) {
    const usableW = width - PAD.left - PAD.right;
    const baseY = height - PAD.bottom;
    const maxH = height - PAD.top - PAD.bottom;

    ctx.beginPath();
    ctx.moveTo(PAD.left, baseY);
    for (let i = 0; i < spectrumBins.length; i++) {
      const t = i / (spectrumBins.length - 1);
      const x = PAD.left + t * usableW;
      const norm = (spectrumBins[i] ?? 0) / 255;
      const y = baseY - norm * maxH * 0.78;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width - PAD.right, baseY);
    ctx.closePath();

    const specGrad = ctx.createLinearGradient(0, PAD.top, 0, baseY);
    specGrad.addColorStop(0, 'rgba(91, 155, 255, 0.18)');
    specGrad.addColorStop(1, 'rgba(91, 155, 255, 0.02)');
    ctx.fillStyle = specGrad;
    ctx.fill();
  }

  // 3. Composite EQ Curve
  const filters = getActiveFilters();
  const response = computeCompositeResponseDb(filters, GRAPH_FREQS);
  const zeroY = dbToY(0, height, PAD.top, PAD.bottom);

  ctx.beginPath();
  for (let i = 0; i < GRAPH_FREQS.length; i++) {
    const x = freqToX(GRAPH_FREQS[i]!, width, PAD.left, PAD.right);
    const y = dbToY(response[i]!, height, PAD.top, PAD.bottom);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }

  // Soft curve fill
  ctx.save();
  ctx.lineTo(width - PAD.right, zeroY);
  ctx.lineTo(PAD.left, zeroY);
  ctx.closePath();
  ctx.fillStyle = isActive ? 'rgba(91, 155, 255, 0.12)' : 'rgba(150, 160, 175, 0.06)';
  ctx.fill();
  ctx.restore();

  // Stroke
  ctx.beginPath();
  for (let i = 0; i < GRAPH_FREQS.length; i++) {
    const x = freqToX(GRAPH_FREQS[i]!, width, PAD.left, PAD.right);
    const y = dbToY(response[i]!, height, PAD.top, PAD.bottom);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = isActive ? '#5b9bff' : 'rgba(160, 170, 185, 0.45)';
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 4. Individual Band Nodes (clean minimal handles; exact readouts only on hover/drag)
  filters.forEach((flt, idx) => {
    const nx = freqToX(flt.frequency, width, PAD.left, PAD.right);
    const ny = dbToY(flt.gain, height, PAD.top, PAD.bottom);
    const isHot = idx === hoveredNodeIdx || idx === draggingNodeIdx;
    const isSel = idx === selectedNodeIdx;

    if (isHot || isSel) {
      ctx.beginPath();
      ctx.arc(nx, ny, 11, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(91, 155, 255, 0.2)';
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(nx, ny, isHot || isSel ? 5.5 : 4.2, 0, Math.PI * 2);
    ctx.fillStyle = !flt.enabled
      ? '#4a505d'
      : isHot || isSel
        ? '#ffffff'
        : isActive
          ? '#5b9bff'
          : '#7f8796';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#171a20';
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
    const ny = dbToY(flt.gain, rect.height, PAD.top, PAD.bottom);
    const dist = Math.hypot(mx - nx, my - ny);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = idx;
    }
  });

  return bestIdx;
}

function updateTooltip(nodeIdx: number): void {
  const flt = workingFilters[nodeIdx];
  if (!flt) {
    tooltip.hidden = true;
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const x = freqToX(flt.frequency, rect.width, PAD.left, PAD.right);
  const y = dbToY(flt.gain, rect.height, PAD.top, PAD.bottom);

  ttType.textContent = flt.type === 'lowshelf' ? 'LSC' : flt.type === 'highshelf' ? 'HSC' : 'PK';
  ttFreq.textContent = formatFrequency(flt.frequency);
  ttGain.textContent = `${flt.gain >= 0 ? '+' : ''}${flt.gain.toFixed(1)} dB`;
  ttQ.textContent = `Q ${flt.q.toFixed(2)}`;

  tooltip.style.left = `${Math.max(70, Math.min(rect.width - 70, x))}px`;
  tooltip.style.top = `${Math.max(38, y)}px`;
  tooltip.hidden = false;
}

function syncNodeBar(): void {
  const flt = workingFilters[selectedNodeIdx];
  if (!flt) {
    nodeBar.hidden = true;
    return;
  }
  nodeBar.hidden = false;
  nbType.value = flt.type;
  nbFreq.value = String(Math.round(flt.frequency));
  nbGain.value = flt.gain.toFixed(1);
  nbQ.value = flt.q.toFixed(2);
  nbToggle.textContent = flt.enabled ? 'On' : 'Off';
}

// ---- Canvas Pointer Interactions ----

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
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    flt.frequency = Math.round(xToFreq(mx, rect.width, PAD.left, PAD.right));
    flt.gain = Math.round(yToDb(my, rect.height, PAD.top, PAD.bottom) * 10) / 10;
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
  if (hit !== -1) {
    updateTooltip(hit);
  } else {
    tooltip.hidden = true;
  }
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
    const idx = draggingNodeIdx !== -1 ? draggingNodeIdx : hoveredNodeIdx !== -1 ? hoveredNodeIdx : selectedNodeIdx;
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
  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
  const name = prompt('Save tweaked curve as custom profile:', `${resolved.profile.name} (Custom)`);
  if (!name?.trim()) return;

  const preamp = computeAutoPreampDb(workingFilters);
  const custom: EqProfile = {
    id: `custom-${Date.now()}`,
    name: name.trim(),
    type: resolved.profile.type,
    source: 'Custom',
    preamp,
    filters: workingFilters.map((f) => ({ ...f })),
    isCustom: true,
  };

  state = await patchState((cur) => ({
    ...cur,
    customProfiles: [custom, ...cur.customProfiles],
    activeProfileId: custom.id,
    activeFiltersOverride: null,
  }));
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

// ---- Render UI ----

function renderTopbar(): void {
  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
  const preamp = state.dsp.autoPreamp
    ? computeAutoPreampDb(workingFilters)
    : Math.min(0, resolved.profile.preamp);

  powerBtn.setAttribute('aria-pressed', String(state.dsp.masterEnabled));
  bypassBtn.setAttribute('aria-pressed', String(state.dsp.bypass));
  profileNameEl.textContent = resolved.profile.name;

  if (resolved.autoMatchedBy) {
    autoBadge.hidden = false;
    autoBadge.textContent = resolved.autoMatchedBy === 'site' ? 'Auto · Site' : 'Auto · Device';
    autoBadge.title = resolved.autoMatchedLabel ?? '';
  } else {
    autoBadge.hidden = true;
  }

  const isModified = resolved.autoMatchedBy === null && state.activeFiltersOverride !== null;
  modifiedBadge.hidden = !isModified;
  btnSaveCustom.hidden = !isModified;

  preampPill.classList.toggle('is-active', preamp < 0);
  preampValEl.textContent = `${preamp.toFixed(1)} dB`;

  volumeSlider.value = String(state.dsp.volume);
  volumeValEl.textContent = `${state.dsp.volume}%`;
}

function renderDspRack(): void {
  const { crossfeed, loudness, nightMode, balance, limiter } = state.dsp;

  // Crossfeed
  dspCrossfeedOn.checked = crossfeed.enabled;
  cardCrossfeed.classList.toggle('is-open', crossfeed.enabled);
  cfFeed.value = String(crossfeed.feedDb);
  cfFeedVal.textContent = `${crossfeed.feedDb.toFixed(1)} dB`;
  cfCutoff.value = String(crossfeed.cutoffHz);
  cfCutoffVal.textContent = `${crossfeed.cutoffHz} Hz`;
  cfPresetGroup.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.preset === crossfeed.preset);
  });

  // Loudness
  dspLoudnessOn.checked = loudness.enabled;
  cardLoudness.classList.toggle('is-open', loudness.enabled);
  const loudPct = Math.round(loudness.strength * 100);
  loudnessStrength.value = String(loudPct);
  loudnessStrengthVal.textContent = `${loudPct}%`;
  const comp = computeIso226Compensation(state.dsp.volume, loudness.strength);
  loudnessLiveHint.textContent =
    state.dsp.volume < 100
      ? `Active at ${state.dsp.volume}% vol: Bass +${comp.bassBoostDb.toFixed(1)} dB · Treble +${comp.trebleBoostDb.toFixed(1)} dB`
      : 'Standby (engages smoothly below 100% volume).';

  // Night Mode
  dspNightOn.checked = nightMode.enabled;
  cardNight.classList.toggle('is-open', nightMode.enabled);
  const nightPct = Math.round(nightMode.strength * 100);
  nightStrength.value = String(nightPct);
  nightStrengthVal.textContent = `${nightPct}%`;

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

  // Limiter
  dspLimiterOn.checked = limiter.enabled;
  cardLimiter.classList.toggle('is-open', limiter.enabled);
  limThresh.value = String(limiter.thresholdDb);
  limThreshVal.textContent = `${limiter.thresholdDb.toFixed(1)} dB`;
}

function renderLibrary(): void {
  const query = libSearch.value;
  const results = searchProfiles({
    query,
    category: libCategory === 'fav' ? 'all' : libCategory,
    favorites: state.favorites,
    recentIds: state.recentIds,
    customProfiles: state.customProfiles,
    limit: 200,
  }).filter((r) => (libCategory === 'fav' ? r.isFavorite : true));

  libCountEl.textContent = `${results.length} profiles`;
  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
  libList.innerHTML = '';

  if (results.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No profiles match your filter.';
    libList.appendChild(empty);
    return;
  }

  for (const entry of results) {
    const row = document.createElement('div');
    row.className = `lib-row${entry.profile.id === resolved.profile.id ? ' is-active' : ''}`;

    const main = document.createElement('div');
    main.className = 'lib-row-main';

    const nameEl = document.createElement('span');
    nameEl.className = 'lib-row-name';
    nameEl.textContent = entry.profile.name;

    const metaEl = document.createElement('span');
    metaEl.className = 'lib-row-meta';
    const typeLabel =
      entry.profile.type === 'over-ear' ? 'Over-Ear' : entry.profile.type === 'tws' ? 'TWS' : 'IEM';
    metaEl.textContent = `${typeLabel} · ${entry.profile.source} · ${entry.profile.filters.length} bands`;

    main.appendChild(nameEl);
    main.appendChild(metaEl);

    const star = document.createElement('button');
    star.type = 'button';
    star.className = `star-btn${entry.isFavorite ? ' is-fav' : ''}`;
    star.textContent = entry.isFavorite ? '★' : '☆';
    star.title = entry.isFavorite ? 'Unpin favorite' : 'Pin to popup top';
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      void toggleFavorite(entry.profile.id);
    });

    row.appendChild(main);
    row.appendChild(star);

    if (entry.profile.isCustom) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.textContent = '×';
      del.title = 'Delete custom profile';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        void deleteCustomProfile(entry.profile.id);
      });
      row.appendChild(del);
    }

    row.addEventListener('click', () => {
      void selectProfile(entry.profile.id);
    });

    libList.appendChild(row);
  }
}

function populateRuleProfileSelects(): void {
  const all = getAllProfiles(state.customProfiles);
  const favSet = new Set(state.favorites);
  const sorted = [...all].sort((a, b) => {
    const af = favSet.has(a.id) ? 0 : 1;
    const bf = favSet.has(b.id) ? 0 : 1;
    if (af !== bf) return af - bf;
    return a.name.localeCompare(b.name);
  });

  for (const select of [siteProfileSelect, deviceProfileSelect]) {
    const prev = select.value;
    select.innerHTML = '';
    for (const p of sorted) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${favSet.has(p.id) ? '★ ' : ''}${p.name}`;
      select.appendChild(opt);
    }
    if (prev && sorted.some((p) => p.id === prev)) {
      select.value = prev;
    }
  }
}

function renderRules(): void {
  populateRuleProfileSelects();

  // Site rules
  siteRulesList.innerHTML = '';
  if (state.siteRules.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No per-site rules yet (e.g. youtube.com → Vocal Boost).';
    siteRulesList.appendChild(empty);
  } else {
    for (const rule of state.siteRules) {
      const target = findProfileById(rule.profileId, state.customProfiles);
      const row = document.createElement('div');
      row.className = 'rule-item';

      row.innerHTML = `
        <div class="rule-info">
          <span class="rule-pattern"></span>
          <span class="rule-arrow">→</span>
          <span class="rule-target"></span>
        </div>
      `;
      row.querySelector('.rule-pattern')!.textContent = rule.pattern;
      row.querySelector('.rule-target')!.textContent = target?.name ?? rule.profileId;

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

      row.append(toggleLabel, delBtn);
      siteRulesList.appendChild(row);
    }
  }

  // Device rules
  deviceRulesList.innerHTML = '';
  if (state.deviceRules.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-note';
    empty.textContent = 'No output device rules yet. Plug in headphones & click Scan Devices.';
    deviceRulesList.appendChild(empty);
  } else {
    for (const rule of state.deviceRules) {
      const target = findProfileById(rule.profileId, state.customProfiles);
      const row = document.createElement('div');
      row.className = 'rule-item';

      row.innerHTML = `
        <div class="rule-info">
          <span class="rule-pattern"></span>
          <span class="rule-arrow">→</span>
          <span class="rule-target"></span>
        </div>
      `;
      row.querySelector('.rule-pattern')!.textContent = rule.deviceMatch;
      row.querySelector('.rule-target')!.textContent = target?.name ?? rule.profileId;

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

      row.append(toggleLabel, delBtn);
      deviceRulesList.appendChild(row);
    }
  }
}

function renderAll(): void {
  renderTopbar();
  renderDspRack();
  renderLibrary();
  renderRules();
  drawGraph();
}

// ---- Actions ----

async function selectProfile(profileId: string): Promise<void> {
  selectedNodeIdx = -1;
  state = await patchState((cur) => ({
    ...cur,
    activeProfileId: profileId,
    activeFiltersOverride: null,
    recentIds: [profileId, ...cur.recentIds.filter((id) => id !== profileId)].slice(0, 8),
  }));
  syncWorkingFiltersFromState();
  syncNodeBar();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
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
  }));
  syncWorkingFiltersFromState();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
}

async function updateDsp(updater: (dsp: PersistedState['dsp']) => PersistedState['dsp']): Promise<void> {
  state = await patchState((cur) => ({
    ...cur,
    dsp: updater(cur.dsp),
  }));
  renderTopbar();
  renderDspRack();
  drawGraph();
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

// Crossfeed
dspCrossfeedOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, crossfeed: { ...d.crossfeed, enabled: dspCrossfeedOn.checked } }));
});

cfPresetGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.preset) return;
  const preset = btn.dataset.preset as CrossfeedPreset;
  const presetDefaults: Record<CrossfeedPreset, { feedDb: number; cutoffHz: number }> = {
    default: { feedDb: 4.5, cutoffHz: 700 },
    cmoy: { feedDb: 6.0, cutoffHz: 700 },
    jmeier: { feedDb: 9.5, cutoffHz: 650 },
  };
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset, ...presetDefaults[preset] },
  }));
});

cfFeed.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset: 'default', feedDb: Number.parseFloat(cfFeed.value) },
  }));
});

cfCutoff.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    crossfeed: { ...d.crossfeed, preset: 'default', cutoffHz: Number.parseInt(cfCutoff.value, 10) },
  }));
});

// Loudness
dspLoudnessOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, loudness: { ...d.loudness, enabled: dspLoudnessOn.checked } }));
});

loudnessStrength.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    loudness: { ...d.loudness, strength: Number.parseInt(loudnessStrength.value, 10) / 100 },
  }));
});

// Night Mode
dspNightOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, nightMode: { ...d.nightMode, enabled: dspNightOn.checked } }));
});

nightStrength.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    nightMode: { ...d.nightMode, strength: Number.parseInt(nightStrength.value, 10) / 100 },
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

// Limiter
dspLimiterOn.addEventListener('change', () => {
  void updateDsp((d) => ({ ...d, limiter: { ...d.limiter, enabled: dspLimiterOn.checked } }));
});

limThresh.addEventListener('input', () => {
  void updateDsp((d) => ({
    ...d,
    limiter: { ...d.limiter, thresholdDb: Number.parseFloat(limThresh.value) },
  }));
});

// ---- Section 3 Tabs, Library, Import & Rules ----

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    tabBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
    paneLibrary.hidden = tab !== 'library';
    paneImport.hidden = tab !== 'import';
    paneRules.hidden = tab !== 'rules';
    libCountEl.hidden = tab !== 'library';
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

// EqualizerAPO live parser preview
impText.addEventListener('input', () => {
  const text = impText.value.trim();
  if (!text) {
    impStatus.textContent = 'Paste EqualizerAPO text to preview';
    return;
  }
  const parsed = parseAutoEqText(text);
  const autoPreamp = computeAutoPreampDb(parsed.filters);
  impStatus.textContent =
    parsed.filters.length > 0
      ? `Parsed ${parsed.filters.length} filter${parsed.filters.length === 1 ? '' : 's'} · Auto-Preamp ${autoPreamp.toFixed(1)} dB`
      : 'No valid EqualizerAPO filters detected';
});

btnImportApo.addEventListener('click', async () => {
  const parsed = parseAutoEqText(impText.value);
  if (parsed.filters.length === 0) {
    impStatus.textContent = 'Please paste valid EqualizerAPO filter lines first.';
    return;
  }

  const name = impName.value.trim() || `Custom Profile ${state.customProfiles.length + 1}`;
  const profile: EqProfile = {
    id: `custom-${Date.now()}`,
    name,
    type: impType.value as DeviceCategory,
    source: 'Imported (.txt)',
    preamp: parsed.preamp < 0 ? parsed.preamp : computeAutoPreampDb(parsed.filters),
    filters: parsed.filters,
    isCustom: true,
  };

  state = await patchState((cur) => ({
    ...cur,
    customProfiles: [profile, ...cur.customProfiles],
    activeProfileId: profile.id,
    activeFiltersOverride: null,
  }));

  impName.value = '';
  impText.value = '';
  impStatus.textContent = `Imported "${profile.name}" and activated.`;
  syncWorkingFiltersFromState();
  renderAll();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

btnCopyApo.addEventListener('click', async () => {
  const preamp = computeAutoPreampDb(workingFilters);
  const apoText = formatAutoEqText(preamp, workingFilters);
  await navigator.clipboard.writeText(apoText);
  impStatus.textContent = 'Copied active profile as EqualizerAPO .txt.';
});

btnExportJson.addEventListener('click', () => {
  const bundle = createExportBundle(state);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wowdio-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

inputImportJson.addEventListener('change', async () => {
  const file = inputImportJson.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const imported = parseExportBundle(text);
    state = await patchState((cur) => ({
      ...cur,
      ...imported,
      customProfiles: imported.customProfiles ?? cur.customProfiles,
      favorites: imported.favorites ?? cur.favorites,
      siteRules: imported.siteRules ?? cur.siteRules,
      deviceRules: imported.deviceRules ?? cur.deviceRules,
      dsp: imported.dsp ?? cur.dsp,
    }));
    syncWorkingFiltersFromState();
    renderAll();
    impStatus.textContent = 'Imported JSON backup successfully.';
    await sendRuntimeMessage({ type: 'APPLY_STATE' });
  } catch (err) {
    impStatus.textContent = err instanceof Error ? err.message : 'Failed to parse JSON.';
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
    siteRules: [
      ...cur.siteRules,
      { id: `sr-${Date.now()}`, pattern, profileId, enabled: true },
    ],
  }));
  sitePatternInput.value = '';
  renderRules();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

// Output Device Auto-Switching
async function scanOutputDevices(requestPermissionIfEmpty = false): Promise<void> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    deviceStatusEl.textContent = 'Output device enumeration is unavailable in this browser.';
    return;
  }

  try {
    let devices = await navigator.mediaDevices.enumerateDevices();
    let outputs = devices.filter((d) => d.kind === 'audiooutput' && d.label);

    if (outputs.length === 0 && requestPermissionIfEmpty && navigator.mediaDevices.getUserMedia) {
      // Requesting a momentary audio permission reveals device labels per browser privacy policy
      try {
        const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        tempStream.getTracks().forEach((t) => t.stop());
        devices = await navigator.mediaDevices.enumerateDevices();
        outputs = devices.filter((d) => d.kind === 'audiooutput' && d.label);
      } catch {
        // User declined permission — still allow manual substring rules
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
      deviceStatusEl.textContent = 'Click "Scan Devices" to list system audio outputs, or type a device name.';
    }
  } catch {
    deviceStatusEl.textContent = 'Could not read audio output devices.';
  }
}

btnRefreshDevices.addEventListener('click', () => {
  void scanOutputDevices(true);
});

btnAddDeviceRule.addEventListener('click', async () => {
  const deviceMatch = deviceMatchInput.value.trim();
  const profileId = deviceProfileSelect.value;
  if (!deviceMatch || !profileId) return;

  state = await patchState((cur) => ({
    ...cur,
    deviceRules: [
      ...cur.deviceRules,
      { id: `dr-${Date.now()}`, deviceMatch, profileId, enabled: true },
    ],
  }));
  deviceMatchInput.value = '';
  renderRules();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    void scanOutputDevices(false);
  });
}

// ---- Live Spectrum & Clip Events ----

ext.runtime.onMessage.addListener((message: RuntimeMessage) => {
  if (message.type === 'AUDIO_SPECTRUM_FRAME') {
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

// Keyboard delete for selected node
window.addEventListener('keydown', (e) => {
  if (selectedNodeIdx === -1) return;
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
  state = await loadState();
  tabStatus = (await sendRuntimeMessage<ActiveTabStatus>({ type: 'GET_STATUS' })) ?? null;
  syncWorkingFiltersFromState();
  renderAll();
  void scanOutputDevices(false);
  void sendRuntimeMessage({ type: 'SET_SPECTRUM_SUBSCRIPTION', enabled: true });
}

void init();
