import { resolveProfileForTab } from '../capture/profile-resolver';
import type { ActiveTabStatus, RuntimeMessage } from '../capture/messages';
import { searchProfiles, type RankedProfile } from '../data/catalog';
import { ext, sendRuntimeMessage } from '../shared/browser-api';
import { drawMiniCurve } from '../shared/curve-renderer';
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

const searchInput = document.getElementById('profile-search') as HTMLInputElement;
const autoBadge = document.getElementById('auto-badge') as HTMLSpanElement;
const chevronBtn = document.getElementById('picker-chevron') as HTMLButtonElement;
const dropdownEl = document.getElementById('profile-dropdown') as HTMLDivElement;
const pickerSection = document.getElementById('picker-section') as HTMLElement;

const curveSection = document.getElementById('curve-section') as HTMLElement;
const curveCanvas = document.getElementById('mini-curve') as HTMLCanvasElement;

const clipDot = document.getElementById('clip-dot') as HTMLSpanElement;
const volumeSlider = document.getElementById('volume-slider') as HTMLInputElement;
const volumeVal = document.getElementById('volume-val') as HTMLSpanElement;
const nightBtn = document.getElementById('night-btn') as HTMLButtonElement;
const editorBtn = document.getElementById('editor-btn') as HTMLButtonElement;

let state: PersistedState;
let tabStatus: ActiveTabStatus | null = null;
let dropdownOpen = false;
let highlightedIndex = 0;
let currentResults: RankedProfile[] = [];
let clipHideTimer: ReturnType<typeof setTimeout> | null = null;

function render(): void {
  if (!state) return;

  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
  const isActive = state.dsp.masterEnabled && !state.dsp.bypass;

  rootEl.classList.toggle('is-off', !state.dsp.masterEnabled);
  powerBtn.setAttribute('aria-pressed', String(state.dsp.masterEnabled));
  bypassBtn.setAttribute('aria-pressed', String(state.dsp.bypass));
  bypassBtn.title = state.dsp.bypass
    ? 'Bypassed (Original Audio) — Click to restore EQ'
    : 'A/B Bypass (Volume-Matched)';

  const titleText = tabStatus?.tabTitle || 'Active Tab';
  tabTitleEl.textContent = titleText;
  tabTitleEl.title = tabStatus?.error ? `${titleText} — ${tabStatus.error}` : titleText;

  // Combobox display (don't clobber user typing while dropdown is open)
  if (!dropdownOpen) {
    searchInput.value = resolved.profile.name;
  }

  // Subtle Auto badge when matched by a site or device rule
  if (resolved.autoMatchedBy) {
    autoBadge.hidden = false;
    autoBadge.title =
      resolved.autoMatchedBy === 'site'
        ? `Auto-switched by site rule (${resolved.autoMatchedLabel})`
        : `Auto-switched by output device (${resolved.autoMatchedLabel})`;
  } else {
    autoBadge.hidden = true;
  }

  // Mini Curve Preview (Auto-Preamp stays silent unless hovered)
  curveSection.title =
    resolved.effectivePreampDb < 0
      ? `${resolved.profile.name} · Auto-Preamp ${resolved.effectivePreampDb.toFixed(1)} dB`
      : `${resolved.profile.name}`;
  drawMiniCurve(curveCanvas, resolved.filters, { active: isActive });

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
  currentResults = searchProfiles({
    query,
    favorites: state.favorites,
    recentIds: state.recentIds,
    customProfiles: state.customProfiles,
    limit: 50,
  });

  if (highlightedIndex >= currentResults.length) {
    highlightedIndex = 0;
  }

  const resolved = resolveProfileForTab(state, tabStatus?.tabUrl);
  dropdownEl.innerHTML = '';

  if (currentResults.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dropdown-empty';
    empty.textContent = 'No matching IEMs or profiles';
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
      hdr.textContent = query.trim() ? 'Matches' : 'Profiles';
      dropdownEl.appendChild(hdr);
    }

    const row = document.createElement('div');
    row.className = 'dropdown-item';
    row.setAttribute('role', 'option');
    if (entry.profile.id === resolved.profile.id) row.classList.add('is-selected');
    if (idx === highlightedIndex) row.classList.add('is-highlighted');

    const main = document.createElement('div');
    main.className = 'item-main';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'item-name';
    nameSpan.textContent = entry.profile.name;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'item-meta';
    const typeLabel =
      entry.profile.type === 'over-ear'
        ? 'Over-Ear'
        : entry.profile.type === 'tws'
          ? 'TWS'
          : 'IEM';
    metaSpan.textContent =
      entry.profile.id === 'flat'
        ? 'Neutral'
        : `${typeLabel} · ${entry.profile.source}`;

    main.appendChild(nameSpan);
    main.appendChild(metaSpan);

    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.className = `star-btn${entry.isFavorite ? ' is-fav' : ''}`;
    starBtn.textContent = entry.isFavorite ? '★' : '☆';
    starBtn.title = entry.isFavorite ? 'Unpin favorite' : 'Pin to top';
    starBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void toggleFavorite(entry.profile.id);
    });

    row.appendChild(main);
    row.appendChild(starBtn);

    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      void selectProfile(entry.profile.id);
    });

    dropdownEl.appendChild(row);
  });
}

function openDropdown(clearForSearch: boolean): void {
  dropdownOpen = true;
  highlightedIndex = 0;
  if (clearForSearch) {
    searchInput.select();
  }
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

async function selectProfile(profileId: string): Promise<void> {
  state = await patchState((cur) => {
    const recent = [profileId, ...cur.recentIds.filter((id) => id !== profileId)].slice(0, 8);
    return {
      ...cur,
      activeProfileId: profileId,
      activeFiltersOverride: null,
      recentIds: recent,
    };
  });
  closeDropdown();
  await ensureTabCaptured();
  await sendRuntimeMessage({ type: 'APPLY_STATE' });
}

async function toggleFavorite(profileId: string): Promise<void> {
  state = await patchState((cur) => {
    const exists = cur.favorites.includes(profileId);
    const favorites = exists
      ? cur.favorites.filter((id) => id !== profileId)
      : [profileId, ...cur.favorites];
    return { ...cur, favorites };
  });
  if (dropdownOpen) {
    renderDropdown(searchInput.value === resolveProfileForTab(state, tabStatus?.tabUrl).profile.name ? '' : searchInput.value);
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

searchInput.addEventListener('focus', () => {
  openDropdown(true);
});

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
    if (chosen) void selectProfile(chosen.profile.id);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeDropdown();
    searchInput.blur();
  }
});

chevronBtn.addEventListener('click', () => {
  if (dropdownOpen) {
    closeDropdown();
  } else {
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

// Real-time clip indicator listener (hidden unless clipping occurs)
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
  state = await loadState();
  tabStatus = (await sendRuntimeMessage<ActiveTabStatus>({ type: 'GET_STATUS' })) ?? null;
  render();

  // Auto-attach audio capture when popup opens on a regular webpage while Master Power is ON
  if (state.dsp.masterEnabled && tabStatus && !tabStatus.captured) {
    await ensureTabCaptured();
  }
}

void init();
