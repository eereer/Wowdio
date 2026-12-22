import { computeCompositeResponseDb, generateLogFrequencies } from '../dsp/biquad-math';
import type { EqFilter } from '../dsp/types';

export const MIN_FREQ = 20;
export const MAX_FREQ = 20000;
export const MIN_DB = -15;
export const MAX_DB = 15;

export function freqToX(freq: number, width: number, padLeft = 0, padRight = 0): number {
  const usable = width - padLeft - padRight;
  const clamped = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
  const t = (Math.log10(clamped) - Math.log10(MIN_FREQ)) / (Math.log10(MAX_FREQ) - Math.log10(MIN_FREQ));
  return padLeft + t * usable;
}

export function xToFreq(x: number, width: number, padLeft = 0, padRight = 0): number {
  const usable = Math.max(1, width - padLeft - padRight);
  const t = Math.max(0, Math.min(1, (x - padLeft) / usable));
  return Math.pow(10, Math.log10(MIN_FREQ) + t * (Math.log10(MAX_FREQ) - Math.log10(MIN_FREQ)));
}

export function dbToY(db: number, height: number, padTop = 0, padBottom = 0): number {
  const usable = height - padTop - padBottom;
  const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
  const t = (MAX_DB - clamped) / (MAX_DB - MIN_DB);
  return padTop + t * usable;
}

export function yToDb(y: number, height: number, padTop = 0, padBottom = 0): number {
  const usable = Math.max(1, height - padTop - padBottom);
  const t = Math.max(0, Math.min(1, (y - padTop) / usable));
  return MAX_DB - t * (MAX_DB - MIN_DB);
}

export interface MiniCurveOptions {
  active: boolean;
  accentColor?: string;
}

/**
 * Lightweight, non-interactive silhouette renderer for the 320px toolbar popup.
 */
export function drawMiniCurve(
  canvas: HTMLCanvasElement,
  filters: readonly EqFilter[],
  options: MiniCurveOptions
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(120, Math.round(rect.width || canvas.width));
  const height = Math.max(40, Math.round(rect.height || canvas.height));

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const padX = 8;
  const padY = 8;
  const zeroY = dbToY(0, height, padY, padY);

  // Subtle 0 dB center hairline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, zeroY);
  ctx.lineTo(width - padX, zeroY);
  ctx.stroke();

  const freqs = generateLogFrequencies(160, MIN_FREQ, MAX_FREQ);
  const response = computeCompositeResponseDb(filters, freqs);

  const strokeColor = options.active
    ? (options.accentColor ?? '#5b9bff')
    : 'rgba(160, 170, 185, 0.35)';

  // Build curve path
  ctx.beginPath();
  for (let i = 0; i < freqs.length; i++) {
    const x = freqToX(freqs[i]!, width, padX, padX);
    const y = dbToY(response[i]!, height, padY, padY);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }

  // Soft silhouette fill anchored to 0 dB line
  ctx.save();
  ctx.lineTo(width - padX, zeroY);
  ctx.lineTo(padX, zeroY);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, padY, 0, height - padY);
  if (options.active) {
    grad.addColorStop(0, 'rgba(91, 155, 255, 0.24)');
    grad.addColorStop(0.5, 'rgba(91, 155, 255, 0.06)');
    grad.addColorStop(1, 'rgba(91, 155, 255, 0.22)');
  } else {
    grad.addColorStop(0, 'rgba(160, 170, 185, 0.08)');
    grad.addColorStop(1, 'rgba(160, 170, 185, 0.04)');
  }
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Crisp stroke
  ctx.beginPath();
  for (let i = 0; i < freqs.length; i++) {
    const x = freqToX(freqs[i]!, width, padX, padX);
    const y = dbToY(response[i]!, height, padY, padY);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.restore();
}

export function formatFrequency(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000;
    return k >= 10 ? `${k.toFixed(1)} kHz` : `${k.toFixed(2)} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}
