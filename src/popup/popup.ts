import type {
  ActiveTabStatus,
  RuntimeMessage,
  SelectProfileResponse,
} from '../capture/messages';
import { resolveProfileForTabSync } from '../capture/profile-resolver';
import { searchCatalog, type RankedCatalogItem } from '../data/catalog';
import type { AutoEqIndexEntry } from '../dsp/types';
import { ext, sendRuntimeMessage } from '../shared/browser-api';
import { drawMiniCurve } from '../shared/curve-renderer';
import { getAutoEqIndex } from '../storage/autoeq-db';
import {
  loadState,
  patchState,
  subscribeStateChanges,
  type PersistedState,
} from '../storage/storage';

const rootEl = document.getElementById('popup-root') as HTMLElement;
const powerBtn = document.getElementById('power-btn') as HTMLButtonElement;
const tabTitleEl = document.getElementById('tab-title') as HTMLDivElement;
const bypassBtn = document.getElementById('bypass-btn') as HTMLButtonElement;
const drmNoticeEl = document.getElementById('drm-notice') as HTMLDivElement;

const searchInput = document.getElementById('profile-search') as HTMLInputElement;
const autoBadge = document.getElementById('auto-badge') as HTMLSpanElement;
const chevronBtn = document.getElementById('picker-chevron') as HTMLButtonElement;
const dropdownEl = document.getElementById('profile-dropdown') as HTMLDivElement;
const pickerSection = document.getElementById('picker-section') as HTMLElement;

const curveSection = document.getElementById('curve-section') as HTMLElement;
const curveCanvas = document.getElementById('mini-curve') as HTMLCanvasElement;
const fxPillsEl = document.getElementById('fx-pills') as HTMLDivElement;

const clipDot = document.getElementById('clip-dot') as HTMLSpanElement;
const volumeSlider = document.getElementById('volume-slider') as HTMLInputElement;
const volumeVal = document.getElementById('volume-val') as HTMLSpanElement;
const nightBtn = document.getElementById('night-btn') as HTMLButtonElement;
const editorBtn = document.getElementById('editor-btn') as HTMLButtonElement;

let state: PersistedState;
let tabStatus: ActiveTabStatus | null = null;
let indexEntries: AutoEqIndexEntry[] = [];
let dropdownOpen = false;
let highlightedIndex = 0;
let currentResults: RankedCatalogItem[] = [];
let clipHideTimer: ReturnType<typeof setTimeout> | null = null;
let loadingProfileName: string | null = null;

function renderFxPills(): void {
  const pills: string[] = [];
  const { timePitch, reverb } = state.dsp;

  if (timePitch.enabled && Math.abs(timePitch.speed - 1.0) > 0.005) {
    pills.push(`${timePitch.speed.toFixed(2)}x`);
  }
  if (timePitch.enabled && !timePitch.tapeLink && Math.abs(timePitch.pitchSemitones) >= 0.1) {
    const sign = timePitch.pitchSemitones > 0 ? '+' : '';
    pills.push(`${sign}${timePitch.pitchSemitones.toFixed(1)}st`);
  }
  if (reverb.enabled && reverb.mix > 0) {
    pills.push(`Rev ${Math.round(reverb.mix)}%`);
  }

  if (pills.length === 0) {
    fxPillsEl.hidden = true;
    fxPillsEl.innerHTML = '';
    return;
  }

  fxPillsEl.hidden = false;
  fxPillsEl.innerHTML = '';
  for (const label of pills) {
    const span = document.createElement('span');
    span.className = 'fx-pill';
    span.textContent = label;
    fxPillsEl.appendChild(span);
  }
}

function render(): void {
  if (!state) return;

  const resolved = resolveProfileForTabSync(state, tabStatus?.tabUrl);
  const isBypassed = state.dsp.bypass || resolved.autoBypassed;
  const isActive = state.dsp.masterEnabled && !isBypassed;

  rootEl.classList.toggle('is-off', !state.dsp.masterEnabled);
  powerBtn.setAttribute('aria-pressed', String(state.dsp.masterEnabled));
  bypassBtn.setAttribute('aria-pressed', String(isBypassed));
  bypassBtn.title = isBypassed
    ? 'Bypassed (Original Audio) — Click to restore EQ'
    : 'A/B Bypass (Volume-Matched)';

  const titleText = tabStatus?.tabTitle || 'Active Tab';
  tabTitleEl.textContent = titleText;
  tabTitleEl.title = tabStatus?.error ? `${titleText} — ${tabStatus.error}` : titleText;

  // Slim 1-line Firefox CORS/DRM notice (hidden unless blocked)
  if (tabStatus?.drmNotice) {
    drmNoticeEl.hidden = false;
    drmNoticeEl.textContent = tabStatus.drmNotice;
    drmNoticeEl.title = tabStatus.drmNotice;
  } else {
    drmNoticeEl.hidden = true;
  }

  if (!dropdownOpen) {
    searchInput.value = loadingProfileName
      ? `Loading ${loadingProfileName}…`
      : (tabStatus?.resolvedProfileName || resolved.profile.name);
  }

  if (resolved.autoMatchedBy) {
    autoBadge.hidden = false;
    autoBadge.textContent = resolved.autoBypassed ? 'Auto-Bypass' : 'Auto';
    autoBadge.title =
      resolved.autoMatchedBy === 'site'
        ? `Auto-matched by site rule (${resolved.autoMatchedLabel})`
        : `Auto-matched by output device (${resolved.autoMatchedLabel})`;
  } else {
    autoBadge.hidden = true;
  }

  // Mini Curve Preview — Auto-Preamp stays silent unless hovered
  curveSection.title =
    resolved.effectivePreampDb < 0
      ? `${resolved.profile.name} · Auto-Preamp ${resolved.effectivePreampDb.toFixed(1)} dB`
      : resolved.profile.name;
  drawMiniCurve(curveCanvas, resolved.effectiveEqFilters, { active: isActive });
  renderFxPills();

  // Quick Strip
  volumeSlider.value = String(state.dsp.volume);
  volumeVal.textContent = `${state.dsp.volume}%`;
  nightBtn.setAttribute('aria-pressed', String(state.dsp.nightMode.enabled));

  if (tabStatus?.clipping) {
    showClipIndicator();
  }
}

function showClipIndicator(): void {
  clipDot.hidden = false;
  if (clipHideTimer !== null) clearTimeout(clipHideTimer);
  clipHideTimer = setTimeout(() => {
    clipDot.hidden = true;
  }, 1500);
}

function renderDropdown(query: string): void {
  currentResults = searchCatalog({
    query,
    favorites: state.favorites,
    recentIds: state.recentIds,
    customProfiles: state.customProfiles,
    indexEntries,
    limit: 60,
  });

  if (highlightedIndex >= currentResults.length) {
    highlightedIndex = 0;
  }

  const activeId = tabStatus?.resolvedProfileId ?? state.activeProfileId;
  dropdownEl.innerHTML = '';

  if (currentResults.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dropdown-empty';
    empty.textContent = 'No matching headphones or profiles';
    dropdownEl.appendChild(empty);
    return;
  }

  let shownFavHeader = false;
  let shownOtherHeader = false;

  currentResults.forEach((entry, idx) => {
    if (entry.isFavorite && !shownFavHeader) {
      shownFavHeader = true;
      const hdr = document.createElement('div');
      hdr.className = 'dropdown-group';
      hdr.textContent = 'Pinned';
      dropdownEl.appendChild(hdr);
    } else if (!entry.isFavorite && shownFavHeader && !shownOtherHeader) {
      shownOtherHeader = true;
      const hdr = document.createElement('div');
      hdr.className = 'dropdown-group';
      hdr.textContent = query.trim() ? 'AutoEQ Matches' : 'Profiles';
      dropdownEl.appendChild(hdr);
    }

    const row = document.createElement('div');
    row.className = 'dropdown-item';
    row.setAttribute('role', 'option');
    if (entry.item.id === activeId) row.classList.add('is-selected');
    if (idx === highlightedIndex) row.classList.add('is-highlighted');

    const main = document.createElement('div');
    main.className = 'item-main';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'item-name';
    nameSpan.textContent = entry.item.name;

    const meta = document.createElement('span');
    meta.className = 'item-meta';

    if (!entry.item.isUtility) {
      const tag = document.createElement('span');
      tag.className = 'type-tag';
      tag.textContent =
        entry.item.type === 'over-ear'
          ? 'Over-Ear'
          : entry.item.type === 'tws'
            ? 'TWS'
            : 'IEM';
      meta.appendChild(tag);
    }

    const src = document.createElement('span');
    src.textContent = entry.item.source;
    meta.appendChild(src);

    main.append(nameSpan, meta);

    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.className = `star-btn${entry.isFavorite ? ' is-fav' : ''}`;
    starBtn.textContent = entry.isFavorite ? '★' : '☆';
    starBtn.title = entry.isFavorite ? 'Unpin favorite' : 'Pin to top';
    starBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void toggleFavorite(entry.item.id);
    });

    row.append(main, starBtn);
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      void selectProfile(entry.item.id, entry.item.name);
    });

    dropdownEl.appendChild(row);
  });
}

function openDropdown(clearForSearch: boolean): void {
  dropdownOpen = true;
  highlightedIndex = 0;
  if (clearForSearch) searchInput.select();
  renderDropdown(clearForSearch ? '' : searchInput.value);
  dropdownEl.hidden = false;
}

function closeDropdown(): void {
  dropdownOpen = false;
  dropdownEl.hidden = true;
  render();
}

async function ensureTabCaptured(): Promise<void> {
  if (!state.dsp.masterEnabled) return;
  const status = await sendRuntimeMessage<ActiveTabStatus>({ type: 'ENSURE_CAPTURE' });
  if (status) {
    tabStatus = status;
    render();
  }
}

async function selectProfile(profileId: string, displayName?: string): Promise<void> {
  loadingProfileName = displayName ?? null;
  closeDropdown();
  render();

  const res = await sendRuntimeMessage<SelectProfileResponse>({
    type: 'SELECT_PROFILE',
    profileId,
  });

  loadingProfileName = null;
  state = await loadState();
  if (res?.status) {
    tabStatus = res.status;
  } else if (res?.error) {
    if (tabStatus) tabStatus.error = res.error;
  }

  render();
  if (res?.ok) {
    await ensureTabCaptured();
  }
}

async function toggleFavorite(profileId: string): Promise<void> {
  state = await patchState((cur) => ({
    ...cur,
    favorites: cur.favorites.includes(profileId)
      ? cur.favorites.filter((id) => id !== profileId)
      : [profileId, ...cur.favorites],
  }));
  if (dropdownOpen) {
    const activeName = tabStatus?.resolvedProfileName ?? '';
    renderDropdown(searchInput.value === activeName ? '' : searchInput.value);
  }
}

// ---- Event Listeners ----

powerBtn.addEventListener('click', async () => {
  const nextEnabled = !state.dsp.masterEnabled;
  state = await patchState((cur) => ({
    ...cur,
    dsp: { ...cur.dsp, masterEnabled: nextEnabled },
  }));
  render();
  if (nextEnabled) {
    await ensureTabCaptured();
  }
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

bypassBtn.addEventListener('click', async () => {
  state = await patchState((cur) => ({
    ...cur,
    dsp: { ...cur.dsp, bypass: !cur.dsp.bypass },
  }));
  render();
  await ensureTabCaptured();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

searchInput.addEventListener('focus', () => openDropdown(true));

searchInput.addEventListener('input', () => {
  if (!dropdownOpen) {
    dropdownOpen = true;
    dropdownEl.hidden = false;
  }
  highlightedIndex = 0;
  renderDropdown(searchInput.value);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!dropdownOpen) openDropdown(false);
    highlightedIndex = Math.min(currentResults.length - 1, highlightedIndex + 1);
    renderDropdown(searchInput.value);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    highlightedIndex = Math.max(0, highlightedIndex - 1);
    renderDropdown(searchInput.value);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const chosen = currentResults[highlightedIndex];
    if (chosen) void selectProfile(chosen.item.id, chosen.item.name);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeDropdown();
    searchInput.blur();
  }
});

chevronBtn.addEventListener('click', () => {
  if (dropdownOpen) closeDropdown();
  else {
    searchInput.focus();
    openDropdown(true);
  }
});

document.addEventListener('mousedown', (e) => {
  if (dropdownOpen && !pickerSection.contains(e.target as Node)) {
    closeDropdown();
  }
});

volumeSlider.addEventListener('input', () => {
  const vol = Number.parseInt(volumeSlider.value, 10);
  volumeVal.textContent = `${vol}%`;
  void patchState((cur) => ({
    ...cur,
    dsp: { ...cur.dsp, volume: vol },
  })).then((next) => {
    state = next;
    void sendRuntimeMessage({ type: 'APPLY_STATE' });
  });
});

nightBtn.addEventListener('click', async () => {
  state = await patchState((cur) => ({
    ...cur,
    dsp: {
      ...cur.dsp,
      nightMode: { ...cur.dsp.nightMode, enabled: !cur.dsp.nightMode.enabled },
    },
  }));
  render();
  await ensureTabCaptured();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
});

editorBtn.addEventListener('click', () => {
  if (ext.runtime.openOptionsPage) {
    ext.runtime.openOptionsPage();
  } else {
    ext.tabs.create({ url: ext.runtime.getURL('options.html') });
  }
});

ext.runtime.onMessage.addListener((message: RuntimeMessage) => {
  if (message.type === 'AUDIO_CLIP_EVENT' && message.event.clipping) {
    showClipIndicator();
  }
});

subscribeStateChanges((next) => {
  state = next;
  render();
});

async function init(): Promise<void> {
  const [loadedState, entries, status] = await Promise.all([
    loadState(),
    getAutoEqIndex(),
    sendRuntimeMessage<ActiveTabStatus>({ type: 'GET_STATUS' }),
  ]);
  state = loadedState;
  indexEntries = entries;
  tabStatus = status ?? null;
  render();

  if (state.dsp.masterEnabled && tabStatus && !tabStatus.captured) {
    await ensureTabCaptured();
  }
}

void init();
