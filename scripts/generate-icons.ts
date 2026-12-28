import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { resolve } from 'node:path';

/**
 * Generates clean, monochrome SVG and PNG icons (16, 48, 128px) for AutoEQ Studio.
 * Zero external dependencies — matte dark tile with a crisp monochrome EQ curve mark.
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
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    const srcStart = y * width * 4;
    raw.set(rgba.subarray(srcStart, srcStart + width * 4), y * stride + 1);
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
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
  const lowBump = 0.28 * Math.exp(-Math.pow((nx + 0.52) / 0.30, 2));
  const midDip = -0.22 * Math.exp(-Math.pow((nx - 0.04) / 0.28, 2));
  const highLift = 0.32 * Math.exp(-Math.pow((nx - 0.54) / 0.26, 2));
  return -(lowBump + midDip + highLift);
}

function renderMonochromePng(size: number): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 1.6 / size;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const nx = ((px + 0.5) / size) * 2 - 1;
      const ny = ((py + 0.5) / size) * 2 - 1;

      const dTile = sdfRoundedRect(nx, ny, 0.92, 0.92, 0.36);
      const tileAlpha = 1 - smoothstep(-aa, aa, dTile);
      if (tileAlpha <= 0) continue;

      // Matte charcoal tile (#1c1e22)
      let lum = 29;

      // Crisp subtle hairline border
      const border = smoothstep(-0.065, -0.02, dTile) * (1 - smoothstep(-0.01, 0.02, dTile));
      lum += border * 30;

      // Hairline 0 dB center axis
      if (Math.abs(nx) < 0.72) {
        const axisAlpha = (1 - smoothstep(0.015, 0.045, Math.abs(ny))) * 0.24;
        lum = lum * (1 - axisAlpha) + 210 * axisAlpha;
      }

      // Monochrome EQ curve stroke
      if (Math.abs(nx) < 0.72) {
        const cy = curveY(nx);
        const eps = 0.01;
        const slope = (curveY(nx + eps) - curveY(nx - eps)) / (2 * eps);
        const dist = Math.abs(ny - cy) / Math.hypot(1, slope);

        const strokeHalf = size <= 16 ? 0.11 : 0.075;
        const lineAlpha = 1 - smoothstep(strokeHalf - aa, strokeHalf + aa, dist);
        lum = lum * (1 - lineAlpha) + 240 * lineAlpha;
      }

      // Minimal monochrome control points for 48px+
      if (size >= 48) {
        for (const dx of [-0.52, 0.04, 0.54]) {
          const dy = curveY(dx);
          const dotDist = Math.hypot(nx - dx, ny - dy);
          const ringAlpha = 1 - smoothstep(0.11 - aa, 0.11 + aa, dotDist);
          const coreAlpha = 1 - smoothstep(0.065 - aa, 0.065 + aa, dotDist);
          lum = lum * (1 - ringAlpha) + 29 * ringAlpha;
          lum = lum * (1 - coreAlpha) + 248 * coreAlpha;
        }
      }

      const v = Math.max(0, Math.min(255, Math.round(lum)));
      const idx = (py * size + px) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = Math.round(tileAlpha * 255);
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

const MONOCHROME_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="6" y="6" width="116" height="116" rx="26" fill="#1C1E22" stroke="#363A42" stroke-width="4"/>
  <line x1="20" y1="64" x2="108" y2="64" stroke="#6B7280" stroke-width="2" stroke-opacity="0.45"/>
  <path d="M20 64 C32 42, 42 42, 54 64 C66 84, 76 80, 88 52 C96 36, 102 44, 108 54" stroke="#F1F3F5" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="38" cy="48" r="5.5" fill="#F1F3F5" stroke="#1C1E22" stroke-width="3"/>
  <circle cx="70" cy="75" r="5.5" fill="#F1F3F5" stroke="#1C1E22" stroke-width="3"/>
  <circle cx="96" cy="46" r="5.5" fill="#F1F3F5" stroke="#1C1E22" stroke-width="3"/>
</svg>
`;

const outDir = resolve(process.cwd(), 'public', 'icons');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'icon.svg'), MONOCHROME_SVG, 'utf8');
for (const size of [16, 48, 128]) {
  writeFileSync(resolve(outDir, `icon${size}.png`), renderMonochromePng(size));
}
console.log('Generated monochrome SVG + PNG icons in public/icons (16, 48, 128px).');
