// Gera IRs de gabinete sinteticos (sem licenca de terceiros) no formato da Cube Baby: 512 amostras, 48 kHz, mono, WAV float32.
// Uso: node tools/gen-ir.mjs [pasta-de-saida]
import fs from 'node:fs';
const FS = 48000, N = 512;
const bq = (type, f0, q, gainDb = 0) => { // RBJ cookbook
  const w = 2 * Math.PI * f0 / FS, c = Math.cos(w), s = Math.sin(w), A = 10 ** (gainDb / 40), al = s / (2 * q); let b0, b1, b2, a0, a1, a2;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; } // peak
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
};
const run = (x, [b0, b1, b2, a1, a2]) => { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; y[i] = v; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; } return y; };
export function makeIr({ hp, lp, lpOrder = 2, peaks = [], reflect = [] }) {
  let x = new Float32Array(N); x[8] = 1;
  for (const [ms, g] of reflect) x[8 + Math.round(ms * FS / 1000)] += g;
  x = run(x, bq('hp', hp, 0.7)); x = run(x, bq('hp', hp, 0.7));
  for (let k = 0; k < lpOrder; k++) x = run(x, bq('lp', lp, 0.707));
  for (const [f, q, g] of peaks) x = run(x, bq('peak', f, q, g));
  const fade = 96; for (let i = 0; i < fade; i++) x[N - 1 - i] *= i / fade;
  const pk = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0); return x.map((v) => v * 0.97 / pk);
}
export const IRS = {
  'pop-jazz-chorus-reverb': { hp: 85, lp: 3300, lpOrder: 3, peaks: [[130, 0.9, 4], [1800, 0.8, -2], [3000, 1.2, 1.5]], reflect: [[0.5, 0.12]] },
  'worship-delay': { hp: 105, lp: 5600, lpOrder: 2, peaks: [[160, 0.9, 1.5], [2600, 1.0, 4.5], [4800, 1.5, 2]], reflect: [[0.35, 0.1]] },
  'november-rain-distorcao': { hp: 80, lp: 4300, lpOrder: 4, peaks: [[110, 1.0, 5], [500, 0.8, -2], [2300, 1.1, 3.5]], reflect: [[0.6, 0.18], [1.1, 0.08]] },
};
export function wavFloat32(x) {
  const b = Buffer.alloc(44 + x.length * 4); b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(FS, 24); b.writeUInt32LE(FS * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(x.length * 4, 40);
  x.forEach((v, i) => b.writeFloatLE(v, 44 + i * 4)); return b;
}
if (process.argv[1] && process.argv[1].endsWith('gen-ir.mjs')) {
  const dir = process.argv[2] || 'assets/ir'; fs.mkdirSync(dir, { recursive: true });
  for (const [n, p] of Object.entries(IRS)) { const x = makeIr(p); fs.writeFileSync(`${dir}/${n}.wav`, wavFloat32(x)); console.log(n, 'ok', x.length, 'amostras'); }
}
