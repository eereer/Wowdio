# AutoEQ Studio

> **Note:** This project is **vibecoded** and **fully built by AI** (Google Antigravity / Gemini).

Cross-browser (**Chromium MV3** & **Firefox MV3**) Wavelet-style audio equalizer and real-time DSP effects extension powered by the Web Audio API and a live-updatable [AutoEq](https://github.com/jaakkopasanen/AutoEq) headphone & IEM database.

## Key Capabilities

- **5,900+ Real AutoEQ Profiles + Offline Starter Pack (`src/data/`, `src/storage/autoeq-db.ts`):**
  - Deduplicated, source-ranked headphone directory (`Oratory1990` > `Crinacle` > `Super* Review` > `RTINGS` > `Innerfidelity`) stored in IndexedDB.
  - Pre-bundled offline starter curves for popular IEMs, Over-Ears, and TWS plus built-in utility presets (`Flat`, `Vocal Clarity`, `Late-Night Cinema`, `Slowed + Reverb`).
  - On-demand permanent caching of any uncached AutoEq model + 1-click **Update Database (`↻`)** from GitHub.
  - Universal `.txt` importer for EqualizerAPO (`autoeq.app` / `squig.link`) `ParametricEQ.txt` and Wavelet `GraphicEQ.txt`.
- **Web Audio API Studio DSP & FX (`src/dsp/`):**
  - Composite-curve **Auto-Preamp** (20 Hz–20 kHz peak headroom scan).
  - Dynamic **Parametric EQ** (`PK`, `LSC`, `HSC`, `LP`, `HP`) and **10-band ISO Graphic EQ** (`31 Hz–16 kHz`).
  - **Time & Pitch FX:** Synchronized playback speed (`0.25x–2.0x`), Tape/Vinyl Link (`preservesPitch = false`), and zero-dependency dual-delay-line Hann-windowed `AudioWorklet` Pitch Shifter (`-12` to `+12 st`, auto-bypassed at `0 st`).
  - **Procedural Stereo Reverb:** 5 acoustic spaces (`Room`, `Hall`, `Cathedral`, `Plate`, `Dreamy`) with Mix, debounced Decay, and low-pass Tone damping.
  - **Zero-Overhead Bypassable Modules:** BS2B Crossfeed, ISO 226 Equal-Loudness, Channel Balance & Mono Downmix, Night Mode / Dialogue Normalizer, Safety Limiter, 0 dBFS Peak Clip Detector, and Volume-Matched `A | B` Compare + Bypass.
- **Two-Tier Progressive Disclosure UI:**
  - **Toolbar Popup (~320px):** Master Power, tab title, A/B Bypass, Wavelet-style fuzzy-search combobox (pinned favorites first + `Auto` badge), mini curve silhouette, and quick Volume / Night Mode / Editor strip.
  - **Full-Tab Editor (`options.html`):** Interactive draggable EQ canvas + toggleable faint FFT spectrum, Parametric/Graphic switcher, collapsible DSP & FX rack, searchable AutoEQ browser + live updater, drag-and-drop `.txt` & JSON import/export, per-site URL rules (including `Auto-Bypass`), and opt-in output device auto-switching.

---

## Development & Build Commands

```bash
npm install
npm run sync-db        # Fetch latest AutoEq INDEX.md & verified starter ParametricEQ.txt curves
npm run typecheck      # Strict TypeScript check (tsc --noEmit)
npm test               # Run Vitest unit tests
npm run build          # Emit dist/chromium/ and dist/firefox/
```

---

## Loading the Unpacked Extension

### Chromium (Chrome, Edge, Brave, Vivaldi)
1. Run `npm run build` (emits `dist/chromium/`).
2. Navigate to `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the `dist/chromium` folder.

### Firefox (109+)
1. Run `npm run build` (emits `dist/firefox/`).
2. Navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…**.
4. Select `dist/firefox/manifest.json`.
   *(Note: DRM-protected or untagged cross-origin audio streams on Firefox leave native playback untouched and display a 1-line notice in the popup header.)*

---

## Contributors & Credits

- **Antigravity (Google DeepMind / Gemini)** — AI author & contributor (architecture, DSP engine, UI, build pipeline, and tests)
- **[@eereer](https://github.com/eereer)** — Project direction & prompting
- Headphone & IEM measurements powered by [jaakkopasanen/AutoEq](https://github.com/jaakkopasanen/AutoEq)
