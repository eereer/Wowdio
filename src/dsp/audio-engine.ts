import {
  computeAutoPreampDb,
  computeBypassMatchGainDb,
  computeIso226Compensation,
  dbToLinear,
  linearToDb,
} from './biquad-math';
import {
  PITCH_SHIFTER_INLINE_SOURCE,
  PITCH_SHIFTER_PROCESSOR_NAME,
} from './pitch-shifter-source';
import { createReverbAudioBuffer } from './reverb-ir';
import {
  DEFAULT_DSP_SETTINGS,
  graphicGainsToFilters,
  type ClipEvent,
  type DspSettings,
  type EqFilter,
  type ReverbSpace,
} from './types';

export interface AudioEngineOptions {
  fftSize?: number;
  workletUrl?: string;
  onClip?: (event: ClipEvent) => void;
}

const SMOOTH_TC = 0.015; // ~15ms smooth parameter & bypass transitions
const CLIP_THRESHOLD_LINEAR = 0.998; // ~0 dBFS

/**
 * AutoEQ Studio Web Audio API DSP Engine:
 * Source -> Composite Auto-Preamp -> EQ Filter Bank (Parametric or 10-band Graphic)
 * -> Pitch Shifter Worklet -> Parallel Reverb Send/Return -> ISO 226 Loudness Shelves
 * -> BS2B Crossfeed -> L/R Balance & Mono -> Master Volume -> Night Mode / Safety Limiter
 * -> AnalyserNode (FFT + Clip Detector) -> Destination
 *
 * Parallel volume-matched dry/wet crossfade ensures click-free bypass and never mutes audio.
 */
export class AudioEngine {
  public readonly context: AudioContext;

  private readonly inputNode: GainNode;
  private readonly preampNode: GainNode;
  private readonly volumeNode: GainNode;
  private readonly processedWetGain: GainNode;
  private readonly bypassMatchGain: GainNode;
  private readonly bypassDryGain: GainNode;
  private readonly sumNode: GainNode;
  private readonly analyser: AnalyserNode;

  // Dynamic EQ nodes
  private eqNodes: BiquadFilterNode[] = [];

  // Optional Pitch Shifter AudioWorklet
  private readonly workletUrl?: string;
  private pitchWorkletReady = false;
  private pitchWorkletLoading: Promise<boolean> | null = null;
  private pitchNode: AudioWorkletNode | null = null;

  // Optional Parallel Reverb Send/Return
  private reverbInput: GainNode | null = null;
  private reverbDryGain: GainNode | null = null;
  private reverbConvolver: ConvolverNode | null = null;
  private reverbToneFilter: BiquadFilterNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private reverbOutput: GainNode | null = null;
  private reverbIrKey = '';
  private reverbDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Optional ISO 226 Equal-Loudness
  private loudnessLow: BiquadFilterNode | null = null;
  private loudnessHigh: BiquadFilterNode | null = null;

  // Optional BS2B Crossfeed
  private crossfeedInput: ChannelSplitterNode | null = null;
  private crossfeedOutput: ChannelMergerNode | null = null;
  private crossfeedNodes: AudioNode[] = [];

  // Optional Channel Balance & Mono
  private balanceSplitter: ChannelSplitterNode | null = null;
  private balanceLeftGain: GainNode | null = null;
  private balanceRightGain: GainNode | null = null;
  private balanceMonoNode: GainNode | null = null;
  private balanceMerger: ChannelMergerNode | null = null;

  // Optional Night Mode & Safety Limiter
  private nightPresence: BiquadFilterNode | null = null;
  private nightCompressor: DynamicsCompressorNode | null = null;
  private nightMakeup: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;

  // State
  private parametricFilters: EqFilter[] = [];
  private manualPreampDb = 0;
  private effectivePreampDb = 0;
  private settings: DspSettings = structuredClone(DEFAULT_DSP_SETTINGS);
  private connectedSource: AudioNode | null = null;

  // Metering & clip detection
  private readonly timeDomainBuffer: Float32Array<ArrayBuffer>;
  private readonly frequencyBuffer: Uint8Array<ArrayBuffer>;
  private onClipCallback?: (event: ClipEvent) => void;
  private clipCheckTimer: ReturnType<typeof setInterval> | null = null;
  private lastClipState = false;
  private disposed = false;

  constructor(context?: AudioContext, options: AudioEngineOptions = {}) {
    this.context = context ?? new AudioContext();
    this.workletUrl = options.workletUrl;
    this.onClipCallback = options.onClip;

    this.inputNode = this.context.createGain();
    this.preampNode = this.context.createGain();
    this.volumeNode = this.context.createGain();
    this.processedWetGain = this.context.createGain();

    this.bypassMatchGain = this.context.createGain();
    this.bypassDryGain = this.context.createGain();

    this.sumNode = this.context.createGain();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = options.fftSize ?? 2048;
    this.analyser.smoothingTimeConstant = 0.78;
    this.analyser.minDecibels = -90;
    this.analyser.maxDecibels = -6;

    this.timeDomainBuffer = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    this.frequencyBuffer = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

    // Constant routing
    this.inputNode.connect(this.preampNode);
    this.inputNode.connect(this.bypassMatchGain);
    this.bypassMatchGain.connect(this.bypassDryGain);
    this.bypassDryGain.connect(this.sumNode);

    this.processedWetGain.connect(this.sumNode);
    this.sumNode.connect(this.analyser);
    this.analyser.connect(this.context.destination);

    this.rebuildSignalChain();
    this.applyCrossfadeState(true);
    this.startClipMonitor();
  }

  public attachSource(source: AudioNode): void {
    if (this.connectedSource) {
      try {
        this.connectedSource.disconnect(this.inputNode);
      } catch {
        // Ignore
      }
    }
    this.connectedSource = source;
    source.connect(this.inputNode);
  }

  public attachMediaStream(stream: MediaStream): MediaStreamAudioSourceNode {
    const source = this.context.createMediaStreamSource(stream);
    this.attachSource(source);
    return source;
  }

  public attachMediaElement(element: HTMLMediaElement): MediaElementAudioSourceNode {
    const source = this.context.createMediaElementSource(element);
    this.attachSource(source);
    return source;
  }

  public getEffectivePreampDb(): number {
    return this.effectivePreampDb;
  }

  public getActiveEqFilters(): EqFilter[] {
    if (this.settings.eqMode === 'graphic') {
      return graphicGainsToFilters(this.settings.graphicGains);
    }
    return this.parametricFilters;
  }

  public getSettings(): DspSettings {
    return structuredClone(this.settings);
  }

  public setEqProfile(filters: readonly EqFilter[], manualPreampDb = 0): void {
    const prevSig = this.eqStructureSignature(this.getActiveEqFilters());
    this.parametricFilters = filters.map((f) => ({ ...f }));
    this.manualPreampDb = manualPreampDb;
    const nextSig = this.eqStructureSignature(this.getActiveEqFilters());

    if (prevSig !== nextSig) {
      this.rebuildSignalChain();
    } else {
      this.updateEqNodeParameters();
    }
    this.updatePreampAndBypassMatch();
  }

  public updateSettings(partial: Partial<DspSettings>): void {
    const prev = this.settings;
    const prevActiveEq = this.eqStructureSignature(this.getActiveEqFilters());

    const next: DspSettings = {
      ...prev,
      ...partial,
      graphicGains: partial.graphicGains ? [...partial.graphicGains] : [...prev.graphicGains],
      timePitch: { ...prev.timePitch, ...partial.timePitch },
      reverb: { ...prev.reverb, ...partial.reverb },
      crossfeed: { ...prev.crossfeed, ...partial.crossfeed },
      loudness: { ...prev.loudness, ...partial.loudness },
      nightMode: { ...prev.nightMode, ...partial.nightMode },
      balance: { ...prev.balance, ...partial.balance },
      limiter: { ...prev.limiter, ...partial.limiter },
    };

    this.settings = next;
    const nextActiveEq = this.eqStructureSignature(this.getActiveEqFilters());

    const wantPitch = this.isPitchWorkletActive(next);
    if (wantPitch && !this.pitchWorkletReady) {
      void this.loadPitchWorklet().then((loaded) => {
        if (loaded && !this.disposed && this.isPitchWorkletActive(this.settings)) {
          this.rebuildSignalChain();
        }
      });
    }

    const topologyChanged =
      prevActiveEq !== nextActiveEq ||
      this.isPitchWorkletActive(prev) !== wantPitch ||
      this.isReverbActive(prev) !== this.isReverbActive(next) ||
      this.isLoudnessActive(prev) !== this.isLoudnessActive(next) ||
      this.isCrossfeedActive(prev) !== this.isCrossfeedActive(next) ||
      this.isBalanceActive(prev) !== this.isBalanceActive(next) ||
      prev.balance.mono !== next.balance.mono ||
      this.isNightModeActive(prev) !== this.isNightModeActive(next) ||
      this.isLimiterActive(prev) !== this.isLimiterActive(next);

    if (topologyChanged) {
      this.rebuildSignalChain();
    } else {
      this.updateEqNodeParameters();
      this.updateOptionalStageParameters();
    }

    this.updatePreampAndBypassMatch();
    this.updateVolume();
    this.applyCrossfadeState(false);
  }

  public getSpectrumData(targetBins?: number): Uint8Array {
    this.analyser.getByteFrequencyData(this.frequencyBuffer);
    if (!targetBins || targetBins >= this.frequencyBuffer.length) {
      return this.frequencyBuffer;
    }

    const out = new Uint8Array(targetBins);
    const sampleRate = this.context.sampleRate || 48000;
    const binHz = sampleRate / this.analyser.fftSize;
    const minLog = Math.log10(20);
    const maxLog = Math.log10(Math.min(20000, sampleRate / 2));

    for (let i = 0; i < targetBins; i++) {
      const fStart = Math.pow(10, minLog + (i / targetBins) * (maxLog - minLog));
      const fEnd = Math.pow(10, minLog + ((i + 1) / targetBins) * (maxLog - minLog));
      const idxStart = Math.max(0, Math.floor(fStart / binHz));
      const idxEnd = Math.min(
        this.frequencyBuffer.length - 1,
        Math.max(idxStart, Math.ceil(fEnd / binHz))
      );
      let peak = 0;
      for (let b = idxStart; b <= idxEnd; b++) {
        const v = this.frequencyBuffer[b]!;
        if (v > peak) peak = v;
      }
      out[i] = peak;
    }
    return out;
  }

  public async resume(): Promise<void> {
    if (this.context.state === 'suspended') {
      await this.context.resume();
    }
  }

  public async dispose(closeContext = true): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.clipCheckTimer !== null) {
      clearInterval(this.clipCheckTimer);
      this.clipCheckTimer = null;
    }
    if (this.reverbDebounceTimer !== null) {
      clearTimeout(this.reverbDebounceTimer);
      this.reverbDebounceTimer = null;
    }
    this.disconnectProcessingChain();
    try {
      this.connectedSource?.disconnect();
      this.inputNode.disconnect();
      this.bypassMatchGain.disconnect();
      this.bypassDryGain.disconnect();
      this.processedWetGain.disconnect();
      this.sumNode.disconnect();
      this.analyser.disconnect();
    } catch {
      // Ignore
    }
    if (closeContext && this.context.state !== 'closed') {
      await this.context.close();
    }
  }

  // ---- Pitch Worklet Loader (runtime.getURL + Blob URL fallback) ----

  private async loadPitchWorklet(): Promise<boolean> {
    if (this.pitchWorkletReady) return true;
    if (!this.context.audioWorklet) return false;
    if (this.pitchWorkletLoading) return this.pitchWorkletLoading;

    this.pitchWorkletLoading = (async () => {
      if (this.workletUrl) {
        try {
          await this.context.audioWorklet.addModule(this.workletUrl);
          this.pitchWorkletReady = true;
          return true;
        } catch {
          // Fall back to Blob URL below
        }
      }

      try {
        const blob = new Blob([PITCH_SHIFTER_INLINE_SOURCE], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        try {
          await this.context.audioWorklet.addModule(blobUrl);
          this.pitchWorkletReady = true;
          return true;
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      } catch {
        return false;
      }
    })().finally(() => {
      this.pitchWorkletLoading = null;
    });

    return this.pitchWorkletLoading;
  }

  // ---- Active Stage Predicates (Zero CPU Overhead When Off) ----

  private eqStructureSignature(filters: readonly EqFilter[]): string {
    return filters
      .filter((f) => f.enabled)
      .map((f) => f.type)
      .join(',');
  }

  private isPitchWorkletActive(s: DspSettings): boolean {
    return (
      s.timePitch.enabled &&
      !s.timePitch.tapeLink &&
      Math.abs(s.timePitch.pitchSemitones) >= 0.05
    );
  }

  private isReverbActive(s: DspSettings): boolean {
    return s.reverb.enabled && s.reverb.mix > 0;
  }

  private isLoudnessActive(s: DspSettings): boolean {
    return s.loudness.enabled && s.volume < 100 && s.loudness.strength > 0;
  }

  private isCrossfeedActive(s: DspSettings): boolean {
    return s.crossfeed.enabled;
  }

  private isBalanceActive(s: DspSettings): boolean {
    return (
      s.balance.enabled &&
      (s.balance.mono ||
        Math.abs(s.balance.pan) > 0.001 ||
        Math.abs(s.balance.leftGain - 1) > 0.001 ||
        Math.abs(s.balance.rightGain - 1) > 0.001)
    );
  }

  private isNightModeActive(s: DspSettings): boolean {
    return s.nightMode.enabled;
  }

  private isLimiterActive(s: DspSettings): boolean {
    return s.limiter.enabled;
  }

  // ---- Graph Construction ----

  private disconnectProcessingChain(): void {
    const safeDisconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // Ignore
      }
    };

    safeDisconnect(this.preampNode);
    for (const node of this.eqNodes) safeDisconnect(node);
    this.eqNodes = [];

    safeDisconnect(this.pitchNode);
    this.pitchNode = null;

    safeDisconnect(this.reverbInput);
    safeDisconnect(this.reverbDryGain);
    safeDisconnect(this.reverbConvolver);
    safeDisconnect(this.reverbToneFilter);
    safeDisconnect(this.reverbWetGain);
    safeDisconnect(this.reverbOutput);
    this.reverbInput = null;
    this.reverbDryGain = null;
    this.reverbConvolver = null;
    this.reverbToneFilter = null;
    this.reverbWetGain = null;
    this.reverbOutput = null;
    this.reverbIrKey = '';

    safeDisconnect(this.loudnessLow);
    safeDisconnect(this.loudnessHigh);
    this.loudnessLow = null;
    this.loudnessHigh = null;

    safeDisconnect(this.crossfeedInput);
    safeDisconnect(this.crossfeedOutput);
    for (const node of this.crossfeedNodes) safeDisconnect(node);
    this.crossfeedInput = null;
    this.crossfeedOutput = null;
    this.crossfeedNodes = [];

    safeDisconnect(this.balanceSplitter);
    safeDisconnect(this.balanceLeftGain);
    safeDisconnect(this.balanceRightGain);
    safeDisconnect(this.balanceMonoNode);
    safeDisconnect(this.balanceMerger);
    this.balanceSplitter = null;
    this.balanceLeftGain = null;
    this.balanceRightGain = null;
    this.balanceMonoNode = null;
    this.balanceMerger = null;

    safeDisconnect(this.volumeNode);

    safeDisconnect(this.nightPresence);
    safeDisconnect(this.nightCompressor);
    safeDisconnect(this.nightMakeup);
    this.nightPresence = null;
    this.nightCompressor = null;
    this.nightMakeup = null;

    safeDisconnect(this.limiterNode);
    this.limiterNode = null;
  }

  private rebuildSignalChain(): void {
    this.disconnectProcessingChain();

    let cursor: AudioNode = this.preampNode;

    // 1. EQ Filter Bank (Parametric or 10-band ISO Graphic)
    const activeFilters = this.getActiveEqFilters().filter((f) => f.enabled);
    for (const flt of activeFilters) {
      const biquad = this.context.createBiquadFilter();
      biquad.type = flt.type;
      biquad.frequency.value = flt.frequency;
      biquad.gain.value = flt.gain;
      biquad.Q.value = flt.q;
      cursor.connect(biquad);
      cursor = biquad;
      this.eqNodes.push(biquad);
    }

    // 2. Pitch Shifter AudioWorklet (auto-bypassed at 0 st or when Tape Link is ON)
    if (this.isPitchWorkletActive(this.settings) && this.pitchWorkletReady) {
      try {
        this.pitchNode = new AudioWorkletNode(this.context, PITCH_SHIFTER_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        cursor.connect(this.pitchNode);
        cursor = this.pitchNode;
      } catch {
        this.pitchNode = null;
      }
    }

    // 3. Parallel Reverb Send/Return
    if (this.isReverbActive(this.settings)) {
      this.reverbInput = this.context.createGain();
      this.reverbDryGain = this.context.createGain();
      this.reverbConvolver = this.context.createConvolver();
      this.reverbConvolver.normalize = false;
      this.reverbToneFilter = this.context.createBiquadFilter();
      this.reverbToneFilter.type = 'lowpass';
      this.reverbToneFilter.Q.value = 0.707;
      this.reverbWetGain = this.context.createGain();
      this.reverbOutput = this.context.createGain();

      cursor.connect(this.reverbInput);
      // Dry path
      this.reverbInput.connect(this.reverbDryGain);
      this.reverbDryGain.connect(this.reverbOutput);
      // Wet path
      this.reverbInput.connect(this.reverbConvolver);
      this.reverbConvolver.connect(this.reverbToneFilter);
      this.reverbToneFilter.connect(this.reverbWetGain);
      this.reverbWetGain.connect(this.reverbOutput);

      cursor = this.reverbOutput;
    }

    // 4. ISO 226 Loudness Shelves
    if (this.isLoudnessActive(this.settings)) {
      this.loudnessLow = this.context.createBiquadFilter();
      this.loudnessLow.type = 'lowshelf';
      this.loudnessLow.frequency.value = 95;
      this.loudnessLow.Q.value = 0.707;

      this.loudnessHigh = this.context.createBiquadFilter();
      this.loudnessHigh.type = 'highshelf';
      this.loudnessHigh.frequency.value = 9500;
      this.loudnessHigh.Q.value = 0.707;

      cursor.connect(this.loudnessLow);
      this.loudnessLow.connect(this.loudnessHigh);
      cursor = this.loudnessHigh;
    }

    // 5. BS2B Headphone Crossfeed
    if (this.isCrossfeedActive(this.settings)) {
      const { input, output, internal } = this.createBs2bStage();
      cursor.connect(input);
      this.crossfeedInput = input;
      this.crossfeedOutput = output;
      this.crossfeedNodes = internal;
      cursor = output;
    }

    // 6. L/R Balance & Mono Stage
    if (this.isBalanceActive(this.settings)) {
      this.balanceSplitter = this.context.createChannelSplitter(2);
      this.balanceLeftGain = this.context.createGain();
      this.balanceRightGain = this.context.createGain();
      this.balanceMerger = this.context.createChannelMerger(2);

      cursor.connect(this.balanceSplitter);

      if (this.settings.balance.mono) {
        this.balanceMonoNode = this.context.createGain();
        this.balanceMonoNode.gain.value = 0.5;
        this.balanceSplitter.connect(this.balanceMonoNode, 0);
        this.balanceSplitter.connect(this.balanceMonoNode, 1);
        this.balanceMonoNode.connect(this.balanceLeftGain);
        this.balanceMonoNode.connect(this.balanceRightGain);
      } else {
        this.balanceSplitter.connect(this.balanceLeftGain, 0);
        this.balanceSplitter.connect(this.balanceRightGain, 1);
      }

      this.balanceLeftGain.connect(this.balanceMerger, 0, 0);
      this.balanceRightGain.connect(this.balanceMerger, 0, 1);
      cursor = this.balanceMerger;
    }

    // 7. Master Volume
    cursor.connect(this.volumeNode);
    cursor = this.volumeNode;

    // 8. Night Mode / Dialogue Normalizer
    if (this.isNightModeActive(this.settings)) {
      this.nightPresence = this.context.createBiquadFilter();
      this.nightPresence.type = 'peaking';
      this.nightPresence.frequency.value = 2400;
      this.nightPresence.Q.value = 0.9;

      this.nightCompressor = this.context.createDynamicsCompressor();
      this.nightCompressor.attack.value = 0.008;
      this.nightCompressor.release.value = 0.22;

      this.nightMakeup = this.context.createGain();

      cursor.connect(this.nightPresence);
      this.nightPresence.connect(this.nightCompressor);
      this.nightCompressor.connect(this.nightMakeup);
      cursor = this.nightMakeup;
    }

    // 9. Safety Limiter
    if (this.isLimiterActive(this.settings)) {
      this.limiterNode = this.context.createDynamicsCompressor();
      this.limiterNode.knee.value = 0;
      this.limiterNode.ratio.value = 20;
      this.limiterNode.attack.value = 0.001;
      this.limiterNode.release.value = 0.05;
      cursor.connect(this.limiterNode);
      cursor = this.limiterNode;
    }

    cursor.connect(this.processedWetGain);

    this.updateOptionalStageParameters();
    this.updateVolume();
  }

  private createBs2bStage(): {
    input: ChannelSplitterNode;
    output: ChannelMergerNode;
    internal: AudioNode[];
  } {
    const splitter = this.context.createChannelSplitter(2);
    const merger = this.context.createChannelMerger(2);

    const directL = this.context.createGain();
    const directR = this.context.createGain();

    const lpLtoR = this.context.createBiquadFilter();
    lpLtoR.type = 'lowpass';
    lpLtoR.Q.value = 0.707;

    const lpRtoL = this.context.createBiquadFilter();
    lpRtoL.type = 'lowpass';
    lpRtoL.Q.value = 0.707;

    const delayLtoR = this.context.createDelay(0.01);
    const delayRtoL = this.context.createDelay(0.01);

    const feedLtoR = this.context.createGain();
    const feedRtoL = this.context.createGain();

    splitter.connect(directL, 0);
    splitter.connect(directR, 1);
    directL.connect(merger, 0, 0);
    directR.connect(merger, 0, 1);

    splitter.connect(lpLtoR, 0);
    lpLtoR.connect(delayLtoR);
    delayLtoR.connect(feedLtoR);
    feedLtoR.connect(merger, 0, 1);

    splitter.connect(lpRtoL, 1);
    lpRtoL.connect(delayRtoL);
    delayRtoL.connect(feedRtoL);
    feedRtoL.connect(merger, 0, 0);

    return {
      input: splitter,
      output: merger,
      internal: [directL, directR, lpLtoR, lpRtoL, delayLtoR, delayRtoL, feedLtoR, feedRtoL],
    };
  }

  private updateEqNodeParameters(): void {
    const now = this.context.currentTime;
    const activeFilters = this.getActiveEqFilters().filter((f) => f.enabled);
    for (let i = 0; i < Math.min(activeFilters.length, this.eqNodes.length); i++) {
      const flt = activeFilters[i]!;
      const node = this.eqNodes[i]!;
      node.frequency.setTargetAtTime(flt.frequency, now, SMOOTH_TC);
      node.gain.setTargetAtTime(flt.gain, now, SMOOTH_TC);
      node.Q.setTargetAtTime(flt.q, now, SMOOTH_TC);
    }
  }

  private scheduleReverbIrUpdate(space: ReverbSpace, decaySec: number, immediate: boolean): void {
    const key = `${space}:${decaySec.toFixed(2)}`;
    if (key === this.reverbIrKey || !this.reverbConvolver) return;

    const applyIr = () => {
      if (this.disposed || !this.reverbConvolver) return;
      this.reverbConvolver.buffer = createReverbAudioBuffer(this.context, space, decaySec);
      this.reverbIrKey = key;
    };

    if (this.reverbDebounceTimer !== null) {
      clearTimeout(this.reverbDebounceTimer);
      this.reverbDebounceTimer = null;
    }

    if (immediate || !this.reverbIrKey) {
      applyIr();
    } else {
      this.reverbDebounceTimer = setTimeout(applyIr, 120);
    }
  }

  private updateOptionalStageParameters(): void {
    const now = this.context.currentTime;

    // Pitch shifter ratio
    if (this.pitchNode) {
      const ratioParam = this.pitchNode.parameters.get('pitchRatio');
      if (ratioParam) {
        const clampedSt = Math.max(-12, Math.min(12, this.settings.timePitch.pitchSemitones));
        const ratio = Math.pow(2, clampedSt / 12);
        ratioParam.setTargetAtTime(ratio, now, SMOOTH_TC);
      }
    }

    // Parallel Reverb parameters
    if (this.reverbDryGain && this.reverbWetGain && this.reverbToneFilter) {
      const mixNorm = Math.max(0, Math.min(1, this.settings.reverb.mix / 100));
      // Equal-power-like dry/wet curve keeping perceived loudness balanced
      const dryGain = Math.cos(mixNorm * Math.PI * 0.5);
      const wetGain = Math.sin(mixNorm * Math.PI * 0.5) * 1.15;
      const toneHz = Math.max(1000, Math.min(16000, this.settings.reverb.toneHz));

      this.reverbDryGain.gain.setTargetAtTime(dryGain, now, SMOOTH_TC);
      this.reverbWetGain.gain.setTargetAtTime(wetGain, now, SMOOTH_TC);
      this.reverbToneFilter.frequency.setTargetAtTime(toneHz, now, SMOOTH_TC);
      this.scheduleReverbIrUpdate(this.settings.reverb.space, this.settings.reverb.decaySec, false);
    }

    // ISO 226 Loudness
    if (this.loudnessLow && this.loudnessHigh) {
      const { bassBoostDb, trebleBoostDb } = computeIso226Compensation(
        this.settings.volume,
        this.settings.loudness.strength
      );
      this.loudnessLow.gain.setTargetAtTime(bassBoostDb, now, SMOOTH_TC);
      this.loudnessHigh.gain.setTargetAtTime(trebleBoostDb, now, SMOOTH_TC);
    }

    // BS2B Crossfeed
    if (this.crossfeedNodes.length === 8) {
      const [directL, directR, lpLtoR, lpRtoL, delayLtoR, delayRtoL, feedLtoR, feedRtoL] =
        this.crossfeedNodes as [
          GainNode,
          GainNode,
          BiquadFilterNode,
          BiquadFilterNode,
          DelayNode,
          DelayNode,
          GainNode,
          GainNode,
        ];

      // Map depth (0..1) -> BS2B crossfeed attenuation (12 dB subtle -> 3.5 dB deep)
      const depth = Math.max(0, Math.min(1, this.settings.crossfeed.depth));
      const feedDb = 12 - depth * 8.5;
      const cutoffHz = Math.max(500, Math.min(1000, this.settings.crossfeed.cutoffHz || 700));
      const crossRatio = dbToLinear(-feedDb);
      const directScale = 1 / (1 + crossRatio * 0.65);
      const feedScale = directScale * crossRatio;
      const itdSeconds = cutoffHz <= 660 ? 0.0003 : 0.00026;

      directL.gain.setTargetAtTime(directScale, now, SMOOTH_TC);
      directR.gain.setTargetAtTime(directScale, now, SMOOTH_TC);
      lpLtoR.frequency.setTargetAtTime(cutoffHz, now, SMOOTH_TC);
      lpRtoL.frequency.setTargetAtTime(cutoffHz, now, SMOOTH_TC);
      delayLtoR.delayTime.setTargetAtTime(itdSeconds, now, SMOOTH_TC);
      delayRtoL.delayTime.setTargetAtTime(itdSeconds, now, SMOOTH_TC);
      feedLtoR.gain.setTargetAtTime(feedScale, now, SMOOTH_TC);
      feedRtoL.gain.setTargetAtTime(feedScale, now, SMOOTH_TC);
    }

    // Channel Balance & Mono
    if (this.balanceLeftGain && this.balanceRightGain) {
      const pan = Math.max(-1, Math.min(1, this.settings.balance.pan));
      const panLeft = pan > 0 ? 1 - pan : 1;
      const panRight = pan < 0 ? 1 + pan : 1;
      const left = Math.max(0, Math.min(1, this.settings.balance.leftGain)) * panLeft;
      const right = Math.max(0, Math.min(1, this.settings.balance.rightGain)) * panRight;
      this.balanceLeftGain.gain.setTargetAtTime(left, now, SMOOTH_TC);
      this.balanceRightGain.gain.setTargetAtTime(right, now, SMOOTH_TC);
    }

    // Night Mode
    if (this.nightCompressor && this.nightPresence && this.nightMakeup) {
      const strength = Math.max(0, Math.min(1, this.settings.nightMode.strength));
      this.nightCompressor.threshold.setTargetAtTime(-18 - strength * 14, now, SMOOTH_TC);
      this.nightCompressor.knee.setTargetAtTime(16, now, SMOOTH_TC);
      this.nightCompressor.ratio.setTargetAtTime(3 + strength * 4, now, SMOOTH_TC);
      this.nightPresence.gain.setTargetAtTime(1.2 + strength * 2.3, now, SMOOTH_TC);
      this.nightMakeup.gain.setTargetAtTime(dbToLinear(strength * 4.5), now, SMOOTH_TC);
    }

    // Safety Limiter
    if (this.limiterNode) {
      const thresh = Math.max(-6, Math.min(-0.1, this.settings.limiter.thresholdDb));
      this.limiterNode.threshold.setTargetAtTime(thresh, now, SMOOTH_TC);
    }
  }

  private updatePreampAndBypassMatch(): void {
    const sampleRate = this.context.sampleRate || 48000;
    const activeFilters = this.getActiveEqFilters();
    const computed = this.settings.autoPreamp
      ? computeAutoPreampDb(activeFilters, sampleRate)
      : Math.min(0, this.manualPreampDb);

    this.effectivePreampDb = computed;

    const now = this.context.currentTime;
    this.preampNode.gain.setTargetAtTime(dbToLinear(computed), now, SMOOTH_TC);

    const volumeLinear = Math.max(0, Math.min(1.5, this.settings.volume / 100));
    if (this.settings.masterEnabled) {
      const matchDb = computeBypassMatchGainDb(activeFilters, computed, sampleRate);
      this.bypassMatchGain.gain.setTargetAtTime(dbToLinear(matchDb) * volumeLinear, now, SMOOTH_TC);
    } else {
      // Master Power OFF -> pure unity passthrough (never mutes playback)
      this.bypassMatchGain.gain.setTargetAtTime(1.0, now, SMOOTH_TC);
    }
  }

  private updateVolume(): void {
    const now = this.context.currentTime;
    const linear = Math.max(0, Math.min(1.5, this.settings.volume / 100));
    this.volumeNode.gain.setTargetAtTime(linear, now, SMOOTH_TC);

    if (this.settings.masterEnabled) {
      const sampleRate = this.context.sampleRate || 48000;
      const matchDb = computeBypassMatchGainDb(
        this.getActiveEqFilters(),
        this.effectivePreampDb,
        sampleRate
      );
      this.bypassMatchGain.gain.setTargetAtTime(dbToLinear(matchDb) * linear, now, SMOOTH_TC);
    }
  }

  private applyCrossfadeState(immediate: boolean): void {
    const useProcessed = this.settings.masterEnabled && !this.settings.bypass;
    const wetTarget = useProcessed ? 1 : 0;
    const dryTarget = useProcessed ? 0 : 1;

    const now = this.context.currentTime;
    if (immediate) {
      this.processedWetGain.gain.setValueAtTime(wetTarget, now);
      this.bypassDryGain.gain.setValueAtTime(dryTarget, now);
    } else {
      this.processedWetGain.gain.cancelScheduledValues(now);
      this.bypassDryGain.gain.cancelScheduledValues(now);
      this.processedWetGain.gain.setTargetAtTime(wetTarget, now, SMOOTH_TC);
      this.bypassDryGain.gain.setTargetAtTime(dryTarget, now, SMOOTH_TC);
    }
  }

  private startClipMonitor(): void {
    this.clipCheckTimer = setInterval(() => {
      if (this.disposed || this.context.state !== 'running') return;
      this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);

      let peak = 0;
      for (let i = 0; i < this.timeDomainBuffer.length; i++) {
        const abs = Math.abs(this.timeDomainBuffer[i]!);
        if (abs > peak) peak = abs;
      }

      const isClipping = peak >= CLIP_THRESHOLD_LINEAR;
      if (isClipping || this.lastClipState) {
        this.lastClipState = isClipping;
        this.onClipCallback?.({
          clipping: isClipping,
          peakLinear: peak,
          peakDbfs: linearToDb(peak),
          timestamp: Date.now(),
        });
      }
    }, 80);
  }
}
