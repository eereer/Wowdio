import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { resolve } from 'node:path';

/**
 * Minimal zero-dependency PNG generator for crisp extension toolbar icons.
 * Draws a rounded dark tile with a glowing accent EQ curve silhouette.
 */
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    const srcStart = y * width * 4;
    raw.set(rgba.subarray(srcStart, srcStart + width * 4), y * stride + 1);
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sdfRoundedRect(x: number, y: number, halfW: number, halfH: number, r: number): number {
  const qx = Math.abs(x) - halfW + r;
  const qy = Math.abs(y) - halfH + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function curveY(nx: number): number {
  // Normalized x in [-1, 1] -> smooth Wavelet-style EQ curve in [-1, 1]
  const lowBump = 0.28 * Math.exp(-Math.pow((nx + 0.55) / 0.32, 2));
  const midDip = -0.22 * Math.exp(-Math.pow((nx - 0.05) / 0.28, 2));
  const highPeak = 0.34 * Math.exp(-Math.pow((nx - 0.58) / 0.26, 2));
  return -(lowBump + midDip + highPeak);
}

function renderIcon(size: number): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 1.5 / size;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // Normalized coords in [-1, 1]
      const nx = ((px + 0.5) / size) * 2 - 1;
      const ny = ((py + 0.5) / size) * 2 - 1;

      const dTile = sdfRoundedRect(nx, ny, 0.92, 0.92, 0.36);
      const tileAlpha = 1 - smoothstep(-aa, aa, dTile);

      if (tileAlpha <= 0) continue;

      // Background dark neutral gradient (#1c1f26 -> #13161b)
      const grad = (ny + 1) * 0.5;
      let r = 28 - grad * 9;
      let g = 31 - grad * 9;
      let b = 38 - grad * 11;

      // Subtle inner border
      const borderBand = smoothstep(-0.07, -0.02, dTile) * (1 - smoothstep(-0.01, 0.02, dTile));
      r += borderBand * 22;
      g += borderBand * 25;
      b += borderBand * 32;

      // Subtle zero-dB baseline
      if (Math.abs(nx) < 0.72) {
        const baseDist = Math.abs(ny);
        const baseAlpha = (1 - smoothstep(0.015, 0.045, baseDist)) * 0.22;
        r = r * (1 - baseAlpha) + 150 * baseAlpha;
        g = g * (1 - baseAlpha) + 165 * baseAlpha;
        b = b * (1 - baseAlpha) + 190 * baseAlpha;
      }

      // Curve stroke + soft fill below curve
      if (Math.abs(nx) < 0.74) {
        const cy = curveY(nx);
        // Approximate perpendicular distance using numerical slope
        const eps = 0.01;
        const slope = (curveY(nx + eps) - curveY(nx - eps)) / (2 * eps);
        const dist = Math.abs(ny - cy) / Math.hypot(1, slope);

        // Soft fill under curve toward baseline
        const inFill = ny > cy && ny < 0.55;
        if (inFill) {
          const fillFade = Math.max(0, 1 - (ny - cy) / 0.75) * 0.28;
          r = r * (1 - fillFade) + 79 * fillFade;
          g = g * (1 - fillFade) + 140 * fillFade;
          b = b * (1 - fillFade) + 255 * fillFade;
        }

        // Glow
        const glow = Math.exp(-dist * 10) * 0.35;
        r = Math.min(255, r + 79 * glow);
        g = Math.min(255, g + 140 * glow);
        b = Math.min(255, b + 255 * glow);

        // Crisp accent line (#5b9bff)
        const strokeHalf = size <= 16 ? 0.1 : 0.075;
        const lineAlpha = 1 - smoothstep(strokeHalf - aa, strokeHalf + aa, dist);
        r = r * (1 - lineAlpha) + 106 * lineAlpha;
        g = g * (1 - lineAlpha) + 166 * lineAlpha;
        b = b * (1 - lineAlpha) + 255 * lineAlpha;
      }

      // Two subtle control dots on the curve (for sizes >= 32)
      if (size >= 32) {
        for (const dx of [-0.55, 0.58]) {
          const dy = curveY(dx);
          const dotDist = Math.hypot(nx - dx, ny - dy);
          const dotAlpha = 1 - smoothstep(0.08 - aa, 0.08 + aa, dotDist);
          r = r * (1 - dotAlpha) + 235 * dotAlpha;
          g = g * (1 - dotAlpha) + 244 * dotAlpha;
          b = b * (1 - dotAlpha) + 255 * dotAlpha;
        }
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(tileAlpha * 255);
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

const outDir = resolve(process.cwd(), 'public', 'icons');
mkdirSync(outDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(resolve(outDir, `icon${size}.png`), renderIcon(size));
}
console.log('Generated icons in public/icons (16, 32, 48, 128px).');
