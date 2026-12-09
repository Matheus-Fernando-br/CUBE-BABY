// Valida e converte os WAV de ir-library/<pacote>/ para setores de 4096 B (somente local; nada e enviado a pedaleira).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseWav, validateIr, convertIr } from '../app/ir.js';
const pack = process.argv[2] || 'guitar-on-demand';
const dir = new URL(`../ir-library/${pack}/`, import.meta.url), out = new URL('../ir-library/converted/', import.meta.url);
mkdirSync(out, { recursive: true });
const manifest = [];
for (const f of readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.wav')).sort()) {
  const wav = parseWav(new Uint8Array(readFileSync(new URL(f, dir))));
  const v = validateIr(wav);
  const item = { file: f, pack, rate: wav.rate, bits: wav.bits, channels: wav.channels, frames: wav.frames, ok: v.ok, errors: v.errors, warnings: v.warnings };
  if (v.ok) { const sec = convertIr(wav, { micDistance: 0 }); const name = f.replace(/\.wav$/i, '.bin'); writeFileSync(new URL(name, out), sec); item.converted = { file: name, bytes: sec.length }; }
  manifest.push(item); console.log(`${v.ok ? 'OK  ' : 'ERRO'} ${f}  ${wav.rate}Hz ${wav.bits}b ${wav.channels}ch ${wav.frames} amostras${item.converted ? ' -> ' + item.converted.bytes + ' B' : ''}${v.errors.length ? ' | ' + v.errors.join('; ') : ''}${v.warnings.length ? ' | aviso: ' + v.warnings.join('; ') : ''}`);
}
writeFileSync(new URL('manifest.json', new URL('../ir-library/', import.meta.url)), JSON.stringify({ generatedAt: new Date().toISOString(), items: manifest }, null, 2));
