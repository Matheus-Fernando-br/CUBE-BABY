// Importacao/validacao/conversao de IR WAV para o setor de ROM da Cube Baby.
// FORMATO VALIDADO nos 8 setores reais lidos da unidade (2026-12-09): setor de 4096 B =
//   [0..4)  marca (uint32 LE, = 1 nos setores de fabrica)
//   [4..8)  nivel (float32 LE, 0.69..0.78 de fabrica)
//   [8..2056) 512 amostras float32 LE (pico ~0.94..0.99, 48 kHz)
//   [2056..4096) zeros
export const IR_LIMITS = { sectorBytes: 4096, samples: 512, headerBytes: 8, rate: 48000, defaultLevel: 0.7, presence: 1, peak: 0.97 };

export function parseWav(buf) {
  const dv = new DataView(buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
  const tag = (o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (dv.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Arquivo não é WAV RIFF válido');
  let o = 12, fmt = null, data = null;
  while (o + 8 <= dv.byteLength) {
    const id = tag(o), size = dv.getUint32(o + 4, true), body = o + 8;
    if (id === 'fmt ') fmt = { format: dv.getUint16(body, true), channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits: dv.getUint16(body + 14, true) };
    if (id === 'data') { data = { offset: body, size: Math.min(size, dv.byteLength - body) }; break; }
    o = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV sem chunks fmt/data');
  const { format, channels, bits } = fmt;
  if (!(format === 1 || format === 3 || format === 0xfffe)) throw new Error(`Formato WAV ${format} não suportado`);
  const bps = bits / 8, frames = Math.floor(data.size / (bps * channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let acc = 0;
    for (let c = 0; c < channels; c++) {
      const p = data.offset + (i * channels + c) * bps;
      let v;
      if (format === 3 && bits === 32) v = dv.getFloat32(p, true);
      else if (bits === 16) v = dv.getInt16(p, true) / 32768;
      else if (bits === 24) { let n = dv.getUint8(p) | (dv.getUint8(p + 1) << 8) | (dv.getUint8(p + 2) << 16); if (n & 0x800000) n |= ~0xffffff; v = n / 8388608; }
      else if (bits === 32) v = dv.getInt32(p, true) / 2147483648;
      else if (bits === 8) v = (dv.getUint8(p) - 128) / 128;
      else throw new Error(`Bit depth ${bits} não suportado`);
      acc += v;
    }
    samples[i] = acc / channels;
  }
  return { ...fmt, frames, samples };
}

export function validateIr(wav) {
  const errors = [], warnings = [];
  if (wav.rate !== IR_LIMITS.rate) warnings.push(`Taxa ${wav.rate} Hz — será reamostrada para 48 kHz (linear, qualidade reduzida)`);
  if (wav.channels !== 1) warnings.push(`${wav.channels} canais — será feito downmix para mono`);
  if (wav.frames > IR_LIMITS.samples) warnings.push(`${wav.frames} amostras — usadas só as primeiras ${IR_LIMITS.samples} (≈10,7 ms) com fade-out`);
  if (wav.frames < 32) errors.push('IR curto demais (<32 amostras)');
  const peak = wav.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  if (peak === 0) errors.push('IR silencioso');
  warnings.push('Atenção: em amplificador de guitarra real mantenha IR CAB em OFF (dupla simulação de gabinete).');
  return { ok: errors.length === 0, errors, warnings, peak };
}

const f32 = (u8, off) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getFloat32(off, true);

// Monta o setor de 4096 B no formato real a partir de 512 amostras float.
export function buildIrSector(samples512, { level = IR_LIMITS.defaultLevel, presence = IR_LIMITS.presence } = {}) {
  if (samples512.length !== IR_LIMITS.samples) throw new Error('sao necessarias exatamente ' + IR_LIMITS.samples + ' amostras');
  const out = new Uint8Array(IR_LIMITS.sectorBytes), dv = new DataView(out.buffer);
  dv.setUint32(0, presence, true); dv.setFloat32(4, level, true);
  for (let i = 0; i < IR_LIMITS.samples; i++) dv.setFloat32(IR_LIMITS.headerBytes + i * 4, samples512[i], true);
  return out;
}

export function parseIrSector(sector) {
  if (sector.length !== IR_LIMITS.sectorBytes) throw new Error('setor deve ter 4096 bytes');
  const dv = new DataView(sector.buffer, sector.byteOffset, sector.byteLength);
  const samples = new Float32Array(IR_LIMITS.samples);
  for (let i = 0; i < samples.length; i++) samples[i] = dv.getFloat32(IR_LIMITS.headerBytes + i * 4, true);
  return { presence: dv.getUint32(0, true), level: dv.getFloat32(4, true), samples };
}

// Confere se um setor tem a cara dos setores reais (usado antes de gravar e ao ler de volta).
export function validateIrSector(sector) {
  const errors = [];
  if (sector.length !== IR_LIMITS.sectorBytes) return { ok: false, errors: ['setor deve ter 4096 bytes'] };
  const { presence, level, samples } = parseIrSector(sector);
  if (presence !== 0 && presence !== 1) errors.push('marca inesperada: ' + presence);
  if (!Number.isFinite(level) || level <= 0 || level > 2) errors.push('nivel fora de 0..2: ' + level);
  let peak = 0; for (const v of samples) { if (!Number.isFinite(v)) { errors.push('amostra nao finita'); break; } peak = Math.max(peak, Math.abs(v)); }
  if (peak > 1.5) errors.push('pico acima de 1.5: ' + peak.toFixed(2));
  if (peak < 1e-3) errors.push('IR silencioso');
  for (let k = IR_LIMITS.headerBytes + IR_LIMITS.samples * 4; k < IR_LIMITS.sectorBytes; k++) if (sector[k] !== 0) { errors.push('cauda do setor nao zerada'); break; }
  return { ok: errors.length === 0, errors, peak };
}

export function convertIr(wav, { micDistance = 0, normalize = true, level = IR_LIMITS.defaultLevel } = {}) {
  let s = wav.samples;
  if (wav.rate !== IR_LIMITS.rate) {
    const n = Math.round((s.length * IR_LIMITS.rate) / wav.rate), r = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i * wav.rate) / IR_LIMITS.rate, a = Math.floor(x), f = x - a; r[i] = s[a] * (1 - f) + (s[Math.min(a + 1, s.length - 1)] * f); }
    s = r;
  }
  const out = new Float32Array(IR_LIMITS.samples);
  out.set(s.subarray(0, IR_LIMITS.samples));
  if (s.length > IR_LIMITS.samples) { const f = 32; for (let i = 0; i < f; i++) out[IR_LIMITS.samples - 1 - i] *= i / f; }
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const gain = (normalize ? IR_LIMITS.peak / peak : 1) * (1 - Math.min(Math.max(micDistance, 0), 100) / 100); // 100% = mudo
  return buildIrSector(out.map((v) => v * gain), { level });
}
