// Draws icon-192.png and icon-512.png (a wave on the app's background) without any package: node tests/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const wave = [[0.22, 0.68], [0.38, 0.42], [0.50, 0.56], [0.64, 0.30], [0.71, 0.40], [0.80, 0.26]];      // inside the safe area of a round icon
const dist = (x, y) => Math.min(...wave.slice(1).map(([bx, by], i) => {
  const [ax, ay] = wave[i], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}));
const crc = (b) => zlib.crc32(b) >>> 0;
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 4 + body.length);
  return out;
};
for (const n of [192, 512]) {
  const raw = Buffer.alloc((n * 3 + 1) * n), S = 3;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let a = 0;
    for (let k = 0; k < S * S; k++) a += dist((x + (k % S + 0.5) / S) / n, (y + (Math.floor(k / S) + 0.5) / S) / n) < 0.032 ? 1 : 0;
    a /= S * S;
    const grid = Math.abs(y / n - 0.78) < 0.004 && x / n > 0.2 && x / n < 0.8 ? 1 : 0;
    const base = grid ? [64, 81, 106] : [16, 23, 34], top = [96, 165, 250], at = y * (n * 3 + 1) + 1 + x * 3;
    for (let c = 0; c < 3; c++) raw[at + c] = Math.round(base[c] * (1 - a) + top[c] * a);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0); head.writeUInt32BE(n, 4); head[8] = 8; head[9] = 2;
  fs.writeFileSync(path.join(root, `icon-${n}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
  console.log(`icon-${n}.png`);
}
