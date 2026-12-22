/* The watches for the box, worn round its cushions.
   A watch in a box is a closed loop: the strap goes over the top of the cushion and under the bottom of it. This
   bends each photographed cut-out (renders/<watch>-plate-cut.png) round a cylinder, gives the case its thickness,
   and writes two files per watch in assets/img: box-<watch>.webp (the watch, no hands: the live hands go on top)
   and box-<watch>-sh.webp (the shadow it presses into the suede). Free and local: node higgsfield/wrap.mjs
   Units are pixels of renders/box-open.png (2688 x 1520). Re-measure CUSHIONS if that photo is re-rolled. */
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REN = path.join(HERE, 'renders'), OUT = path.join(HERE, '..', 'assets', 'img');
const win = {}; new Function('window', fs.readFileSync(path.join(OUT, 'ready.js'), 'utf8'))(win);
const CUT = win.HORAE_READY.cut;

export const CUSHIONS = { anatole: [810, 810], mesembria: [1162, 810], hesperis: [1515, 810], arktos: [1868, 810] };
const W = 340, H = 380, S = 2;          // the patch, and how much finer than the photo it is made
const R = 102;                          // case radius: a 40 mm watch on a 50 mm cushion
const TILT = 0.94;                      // the camera looks slightly down on the dial
const FLAT = 96, TOP = 157, BOTTOM = 153; // the strap lies flat to here, and turns out of sight here
const THICK = 9;                        // how much of the case's side the camera sees

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

async function wrap(m) {
  const fit = CUT[m + '-plate'];
  const { data: src, info } = await sharp(path.join(REN, m + '-plate-cut.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const sw = info.width, sh = info.height, k = fit.r * sw / R, u0 = fit.u * sw, v0 = fit.v * sh;
  /* average over the area one output pixel covers, so fine detail does not sparkle */
  const step = k / S, n = Math.max(1, Math.round(step));
  const at = (x, y) => {
    const px = u0 + x * k, py = v0 + y * k; let r = 0, g = 0, b = 0, a = 0, c = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const X = Math.floor(px + (i - (n - 1) / 2)), Y = Math.floor(py + (j - (n - 1) / 2)); c++;
      if (X < 0 || Y < 0 || X >= sw || Y >= sh) continue;
      const o = (Y * sw + X) * 4, al = src[o + 3] / 255; r += src[o] * al; g += src[o + 1] * al; b += src[o + 2] * al; a += al;
    }
    return a ? [r / a, g / a, b / a, a / c] : [0, 0, 0, 0];
  };
  /* how much strap the photograph has, above and below */
  const reach = d => { let last = 0; for (let y = 0; y < 230; y++) if (at(0, d * y)[3] > 0.9) last = y; return last - 3; };
  const have = { top: reach(-1), bottom: reach(1) };
  const isCase = (x, s, a) => a > 0.5 && (Math.hypot(x, s) <= R * 1.0 || (Math.abs(x) > R * 0.55 && Math.abs(s) < R * 1.36));

  const project = (x, y) => {            // a point on screen -> where it is on the flat photograph
    const top = y < 0, ay = Math.abs(y), end = (top ? TOP : BOTTOM) - 5 * Math.pow(x / (R * 0.52), 2); // the strap is a little domed, so its far edge is too
    if (ay >= end) return null;
    if (ay <= FLAT) return { x, s: y / TILT, phi: 0, top };
    const Rc = end - FLAT, phi = Math.asin((ay - FLAT) / Rc), s0 = FLAT / TILT;
    const arc = Math.min(Rc / TILT, (have[top ? 'top' : 'bottom'] - s0) / (Math.PI / 2));
    return { x: x / (1 - 0.075 * (1 - Math.cos(phi))), s: (top ? -1 : 1) * (s0 + arc * phi), phi, top };
  };
  const w = W * S, h = H * S, out = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i + 0.5) / S - W / 2, y = (j + 0.5) / S - H / 2, q = project(x, y);
    let c = [0, 0, 0, 0];
    if (q) {
      c = at(q.x, q.s);
      if (c[3] > 0) {
        const cs = Math.cos(q.phi), side = Math.abs(q.x) < R * 0.55 ? 1 - 0.3 * Math.min(1, q.phi * 2) * Math.pow(clamp(Math.abs(q.x) / (R * 0.5), 0, 1), 6) : 1;
        let l = q.top ? 0.2 + 0.8 * Math.pow(cs, 0.62) : 0.1 + 0.9 * Math.pow(cs, 0.9);
        const sheen = q.phi && q.top ? 26 * Math.exp(-Math.pow((q.phi - 0.62) / 0.26, 2)) : 0;
        l *= side; c = [c[0] * l + sheen, c[1] * l + sheen, c[2] * l + sheen, c[3]];
      }
      /* the side of the case, below the face: the metal of the nearest edge, going dark toward the cushion */
      if (!isCase(q.x, q.s, c[3])) for (let t = 0.5; t <= THICK; t += 0.5) {
        const e = project(x, y - t); if (!e || y < 0) break;
        const p = at(e.x, e.s);
        if (isCase(e.x, e.s, p[3])) {
          const f = t / THICK, band = 0.62 - 0.44 * f + 0.22 * Math.exp(-Math.pow((f - 0.3) / 0.13, 2));
          const edge = at(e.x * 0.975, e.s * 0.975), g = clamp((THICK - t) * 1.2, 0, 1);
          const col = [0, 1, 2].map(z => edge[z] * band);
          c = [0, 1, 2].map(z => col[z] * g + c[z] * (1 - g)).concat(Math.max(c[3], g)); break;
        }
      }
      /* the case shades the strap just beneath it */
      if (!isCase(q.x, q.s, c[3]) && y > 0 && Math.abs(q.x) < R * 0.55) { const d = y - Math.sqrt(Math.max(0, R * R - x * x)) * TILT - THICK; if (d > 0 && d < 14) { const l = 0.45 + 0.55 * smooth(0, 14, d); c = [c[0] * l, c[1] * l, c[2] * l, c[3]]; } }
    }
    const o = (j * w + i) * 4;
    for (let z = 0; z < 3; z++) out[o + z] = clamp(Math.round(c[z] * [0.985, 0.965, 0.92][z]), 0, 255); // the lamp in the box photo is warm
    out[o + 3] = Math.round(clamp(c[3], 0, 1) * 255);
  }
  const watch = await sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();

  /* shadows: a wide soft one, and a tight dark one where it touches */
  const layer = async (dy, blur, strength) => {
    const a = Buffer.alloc(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const y = j - Math.round(dy * S); if (y >= 0) a[j * w + i] = out[(y * w + i) * 4 + 3] * strength; }
    return sharp(a, { raw: { width: w, height: h, channels: 1 } }).blur(blur * S).extractChannel(0).raw().toBuffer();
  };
  const A = await layer(13, 12, 0.74), B = await layer(4, 3.6, 0.74), shd = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) { const y = (j + 0.5) / S - H / 2, clip = 1 - smooth(BOTTOM - 4, BOTTOM + 5, y);
    for (let i = 0; i < w; i++) { const p = j * w + i, a = 1 - (1 - A[p] / 255) * (1 - B[p] / 255); shd[p * 4] = 22; shd[p * 4 + 1] = 10; shd[p * 4 + 2] = 6; shd[p * 4 + 3] = Math.round(a * clip * 255); } }
  const shadow = await sharp(shd, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
  await sharp(watch).webp({ quality: 88, alphaQuality: 95 }).toFile(path.join(OUT, `box-${m}.webp`));
  await sharp(shadow).resize(W).webp({ quality: 60, alphaQuality: 80 }).toFile(path.join(OUT, `box-${m}-sh.webp`));
  return { watch, shadow };
}

const comps = [];
for (const m of Object.keys(CUSHIONS)) {
  const { watch, shadow } = await wrap(m), [cx, cy] = CUSHIONS[m], left = cx - W / 2, top = cy - H / 2;
  comps.push({ input: await sharp(shadow).resize(W).toBuffer(), left, top }, { input: await sharp(watch).resize(W).toBuffer(), left, top });
  console.log(m, ['', '-sh'].map(x => Math.round(fs.statSync(path.join(OUT, `box-${m}${x}.webp`)).size / 1024) + ' KB').join(' + '));
}
/* tell the site they exist */
win.HORAE_READY.wrap = Object.keys(CUSHIONS);
const rp = path.join(OUT, 'ready.js');
fs.writeFileSync(rp, fs.readFileSync(rp, 'utf8').replace(/window\.HORAE_READY = .*;/, () => 'window.HORAE_READY = ' + JSON.stringify(win.HORAE_READY) + ';'));
/* a proof of all four in the box */
const proof = await sharp(path.join(REN, 'box-open.png')).composite(comps).png().toBuffer();
await sharp(proof).extract({ left: 560, top: 500, width: 1560, height: 560 }).jpeg({ quality: 92 }).toFile(path.join(HERE, 'contact-sheet-box-wrapped.jpg'));

if (process.argv.includes('--zoom')) await sharp(proof).extract({ left: 650, top: 620, width: 1390, height: 370 }).resize(2085).jpeg({ quality: 92 }).toFile(process.argv[process.argv.indexOf('--zoom') + 1]);
