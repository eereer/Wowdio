# Wowdio — Cross-Browser AutoEq Audio Equalizer

A minimal, Wavelet-style parametric audio equalizer extension for **Chrome (Manifest V3)** and **Firefox**, powered by the Web Audio API and a built-in searchable [AutoEq](https://github.com/jaakkopasanen/AutoEq) IEM & headphone database.

## Features

- **Real AutoEq Database (`src/data/`):** Ships with an offline starter pack (`starter-iems.json` including Flat + 11 popular IEMs/TWS) and a compiled verified AutoEq index (`autoeq-db.json` from Oratory1990, Crinacle, Super* Review, and RTINGS). Refresh anytime with `npm run sync-db`.
- **Core Web Audio DSP Engine (`src/dsp/`):**
  - Automatic **Auto-Preamp** peak headroom calculation (20 Hz–20 kHz composite magnitude scan)
  - Dynamic multi-band Parametric EQ (`peaking`, `lowshelf`, `highshelf`)
  - EqualizerAPO `.txt` parser & exporter (`autoeq.app` / `squig.link`)
  - Zero-overhead bypassable DSP modules: **BS2B Crossfeed**, **ISO 226 Equal-Loudness**, **Night Mode / Dialogue Normalizer**, **Channel Balance & Mono**, and **Safety Limiter** with 0 dBFS peak clip detection
  - Click-free, volume-matched **A/B Bypass**
- **Progressive Disclosure UI:**
  - **Toolbar Popup (320px):** Master Power, active tab title, A/B Bypass, Wavelet-style fuzzy-search combobox with pinned favorites & `Auto` rule badge, non-interactive mini curve preview, and quick volume/Night Mode/Editor strip.
  - **Full-Tab Editor (`options.html`):** Interactive drag-and-drop parametric EQ canvas with live FFT spectrum, collapsible DSP rack cards, filterable IEM library, EqualizerAPO `.txt` & JSON import/export, per-site URL rules, and output device auto-switching.
- **Cross-Browser Capture (`src/capture/`):**
  - **Chrome MV3:** `tabCapture` + `offscreen` document audio pipeline
  - **Firefox:** Content-script `createMediaElementSource` with `MutationObserver`

## Commands

```bash
npm install
npm run sync-db      # Fetch verified ParametricEQ.txt profiles from jaakkopasanen/AutoEq
npm run typecheck    # Strict TypeScript check
npm test             # Run Vitest unit tests (parser, Auto-Preamp math, catalog & rules)
npm run build        # Build both dist/chrome and dist/firefox
```

## Loading the Extension

- **Chrome / Chromium:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/chrome`.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and select `dist/firefox/manifest.json`.
