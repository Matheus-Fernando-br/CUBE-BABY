// Importacao/validacao/conversao de IR WAV. Limites documentados (dossie): slot 4096 B,
// mono, 44,1/48 kHz, 24 bits, truncado em 1024 amostras (3072 B). A confirmar no dispositivo.

export const IR_LIMITS = { sectorBytes: 4096, samples: 1024, bits: 24, rates: [44100, 48000], channels: 1 };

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
  if (!IR_LIMITS.rates.includes(wav.rate)) warnings.push(`Taxa ${wav.rate} Hz fora de 44,1/48 kHz — será reamostrada (linear, qualidade reduzida)`);
  if (wav.channels !== 1) warnings.push(`${wav.channels} canais — será feito downmix para mono`);
  if (wav.bits !== 24) warnings.push(`${wav.bits} bits — convertido para 24 bits`);
  if (wav.frames > IR_LIMITS.samples) warnings.push(`${wav.frames} amostras — truncado em ${IR_LIMITS.samples} com fade-out`);
  if (wav.frames < 32) errors.push('IR curto demais (<32 amostras)');
  const peak = wav.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  if (peak === 0) errors.push('IR silencioso');
  warnings.push('Atenção: em amplificador de guitarra real mantenha IR CAB em OFF (dupla simulação de gabinete).');
  return { ok: errors.length === 0, errors, warnings, peak };
}

// Converte para 1024 amostras x 24 bit LE (3072 B), padding 0xFF.. nao assumido: padding com zeros ate 4096 B.
export function convertIr(wav, { micDistance = 0, normalize = true, targetRate = 48000 } = {}) {
  let s = wav.samples;
  if (wav.rate !== targetRate && !IR_LIMITS.rates.includes(wav.rate)) {
    const n = Math.round((s.length * targetRate) / wav.rate), out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i * wav.rate) / targetRate, a = Math.floor(x), f = x - a; out[i] = s[a] * (1 - f) + (s[Math.min(a + 1, s.length - 1)] * f); }
    s = out;
  }
  const out = new Float32Array(IR_LIMITS.samples);
  out.set(s.subarray(0, IR_LIMITS.samples));
  if (s.length > IR_LIMITS.samples) { const f = 64; for (let i = 0; i < f; i++) out[IR_LIMITS.samples - 1 - i] *= i / f; }
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const gain = (normalize ? 0.95 / peak : 1) * (1 - Math.min(Math.max(micDistance, 0), 100) / 100); // 100% = mudo
  const bytes = new Uint8Array(IR_LIMITS.sectorBytes);
  for (let i = 0; i < IR_LIMITS.samples; i++) {
    let n = Math.max(-8388608, Math.min(8388607, Math.round(out[i] * gain * 8388607)));
    if (n < 0) n += 0x1000000;
    bytes[i * 3] = n & 255; bytes[i * 3 + 1] = (n >> 8) & 255; bytes[i * 3 + 2] = (n >> 16) & 255;
  }
  return bytes; // 4096 B; FORMATO INTERNO REAL A CONFIRMAR antes de qualquer escrita
}
