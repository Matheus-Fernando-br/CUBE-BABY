// Codec SysEx da Cube Baby, portado de https://github.com/pferreir/cuvave-midi (engenharia reversa de terceiros,
// GPL-3.0; src/parser.rs e src/lib.rs). NAO validado na sua unidade MB V13: tudo aqui e HIPOTESE ate a leitura real.
// Envelope: F0 + encode7(00 59 | tipo | len24 LE | conteudo | ~soma(conteudo)) + F7.

export const HEADER = [0x00, 0x59];
export const MSG = { INIT_ACK: 0x00, NAME_VERSION: 0x11, ERASE: 0x21, WRITE: 0x22, READ: 0x23, MYSTERY: 0x24 };
export const MEM = { PRESETS_TYPE: 5, PRESETS_ADDR: 0x0000, PRESETS_LEN: 48, IR_TYPE: 0, IR_ADDR: 0x69000, IR_SECTOR: 0x1000, IR_COUNT: 8, READ_CHUNK: 128 };
export const PRESET_ORDER = ['A', 'B', 'C']; // A=+0x00 B=+0x10 C=+0x20 (16 bytes cada)

export function encode7(src) {
  const out = []; let bit = 0, acc = 0;
  for (const b of src) {
    acc = (acc | ((b << (bit & 31)) >>> 0)) >>> 0; bit++;
    for (;;) { out.push(acc & 0x7f); acc >>>= 7; if (bit < 7) break; bit -= 7; }
  }
  out.push(acc & 0x7f);
  return out;
}

export function decode7(src) {
  const out = []; let bit = 0, last = 0;
  for (const b of src) {
    const mask = bit === 0 ? 0xffffffff : (0xffffffff >>> (32 - bit));
    const acc = b & mask;
    if (bit > 0) out.push(((last & 0x7f) | ((acc << (8 - bit)) & 0xff)) & 0xff);
    last = b >> bit; bit = (bit + 1) % 8;
  }
  if (last > 0) out.push(last);
  return out;
}

export const checksum = (content) => (~content.reduce((a, e) => (a + e) & 0xff, 0)) & 0xff;
const le = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
const fromLe = (a) => a.reduce((v, b, i) => (v + b * 2 ** (8 * i)), 0);

export function build(type, content = []) {
  const clear = [...HEADER, type, ...le(content.length, 3), ...content, checksum(content)];
  return [0xf0, ...encode7(clear), 0xf7];
}

export function parse(sysex) {
  const d = Array.from(sysex);
  if (d.length < 6) return { ok: false, error: 'curto demais' };
  if (d[0] !== 0xf0 || d[d.length - 1] !== 0xf7) return { ok: false, error: 'marcadores F0/F7 ausentes' };
  const clear = decode7(d.slice(1, -1));
  if (clear[0] !== HEADER[0] || clear[1] !== HEADER[1]) return { ok: false, error: 'cabecalho 00 59 invalido' };
  const body = clear.slice(2), chk = body.pop();
  const type = body[0], len = fromLe(body.slice(1, 4)), content = body.slice(4);
  if (content.length !== len) return { ok: false, error: 'tamanho do conteudo nao confere' };
  if (chk !== checksum(content)) return { ok: false, error: 'checksum invalido' };
  return { ok: true, type, content };
}

export const requestNameVersion = () => build(MSG.NAME_VERSION, []);
export const readMemory = (memType, addr, len) => build(MSG.READ, [memType, ...le(addr, 4), ...le(len, 3)]);
export const writeMemory = (memType, addr, data) => build(MSG.WRITE, [memType, ...le(addr, 4), ...le(data.length, 3), ...data]); // BLOQUEADO por safety.js
export const eraseMemory = (memType, addr) => build(MSG.ERASE, [memType, ...le(addr, 4)]); // BLOQUEADO por safety.js

export function parseResponse(sysex) {
  const p = parse(sysex); if (!p.ok) return p;
  const c = p.content;
  if (p.type === MSG.NAME_VERSION) return { ok: true, kind: 'nameVersion', name: String.fromCharCode(...c.slice(0, 16)).replace(/\0+$/, ''), extra: c.slice(16) };
  if (p.type === MSG.READ && c.length >= 8) return { ok: true, kind: 'memory', memType: c[0], addr: fromLe(c.slice(1, 5)), len: fromLe(c.slice(5, 8)), data: c.slice(8) };
  if (p.type === MSG.INIT_ACK) return { ok: true, kind: c.length ? 'ack' : 'init', value: c[0] };
  return { ok: true, kind: 'other', type: p.type, content: c };
}

// Classificacao do que vai SAIR: so leituras estruturais reconhecidas sao "read".
export function classifyOutgoing(sysex) {
  const p = parse(sysex); if (!p.ok) return { kind: 'invalid', error: p.error };
  if (p.type === MSG.NAME_VERSION && p.content.length === 0) return { kind: 'read', what: 'nameVersion' };
  if (p.type === MSG.READ && p.content.length === 8) {
    const memType = p.content[0], addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8));
    if ([0, 4, 5].includes(memType) && len > 0 && len <= MEM.READ_CHUNK) return { kind: 'read', what: 'memory', memType, addr, len };
  }
  // Unica escrita reconhecida: banco de presets completo (memoria 5, endereco 0, 48 bytes), validado em hardware em 2026-12-09.
  if (p.type === MSG.WRITE && p.content.length === 8 + MEM.PRESETS_LEN) {
    const memType = p.content[0], addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8));
    if (memType === MEM.PRESETS_TYPE && addr === MEM.PRESETS_ADDR && len === MEM.PRESETS_LEN) return { kind: 'write-bank', data: p.content.slice(8) };
  }
  // Gravacao de IR em ROM (so setores 0..7 de 4 KiB em 0x69000): erase do setor + escrita em blocos <=128 B.
  if (p.type === MSG.ERASE && p.content.length === 5 && p.content[0] === MEM.IR_TYPE) {
    const addr = fromLe(p.content.slice(1, 5)), k = (addr - MEM.IR_ADDR) / MEM.IR_SECTOR;
    if (Number.isInteger(k) && k >= 0 && k < MEM.IR_COUNT) return { kind: 'erase-ir', slot: k };
  }
  if (p.type === MSG.WRITE && p.content.length > 8 && p.content[0] === MEM.IR_TYPE) {
    const addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8)), data = p.content.slice(8);
    const k = Math.floor((addr - MEM.IR_ADDR) / MEM.IR_SECTOR), end = MEM.IR_ADDR + (k + 1) * MEM.IR_SECTOR;
    if (k >= 0 && k < MEM.IR_COUNT && len === data.length && len <= MEM.READ_CHUNK && addr + len <= end) return { kind: 'write-ir', slot: k, addr, data };
  }
  // Estado AO VIVO na RAM (memoria 4): preset ativo e modo LIVE/PRESET, 1 byte cada. Volatil (nada vai para a flash), validado em 2026-12-09.
  if (p.type === MSG.WRITE && p.content.length === 9 && p.content[0] === LIVE.MEM) {
    const addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8)), v = p.content[8];
    if (len === 1 && addr === liveOff(LIVE.PRESET) && (v <= 2 || v === 0xff)) return { kind: 'write-live', field: 'preset', value: v };
    if (len === 1 && addr === liveOff(LIVE.MODE) && [0, 1, 0x80, 0x81].includes(v)) return { kind: 'write-live', field: 'mode', value: v };
  }
  // Banco A/B/C so na RAM (endereco com bit 31): nao grava na flash; ao desligar a pedaleira volta o banco de fabrica.
  if (p.type === MSG.WRITE && p.content.length === 8 + 48 && p.content[0] === 5) {
    const addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8)), d = p.content.slice(8);
    if (addr === 0x80000000 && len === 48 && validateBank(d).ok) return { kind: 'write-live-bank', data: d };
  }
  // Estrutura LIVE (13 bytes de preset) em RAM: usada pelo modo EDIT (copia do preset atual para os "knobs").
  if (p.type === MSG.WRITE && p.content.length === 8 + 13 && p.content[0] === LIVE.MEM) {
    const addr = fromLe(p.content.slice(1, 5)), len = fromLe(p.content.slice(5, 8)), d = p.content.slice(8);
    if (len === 13 && addr === liveOff(LIVE.STRUCT) && PRESET_FIELDS.every((f, i) => d[i] <= PRESET_LIMITS[f])) return { kind: 'write-live-struct', data: d };
  }
  return { kind: 'write-or-unknown', type: p.type };
}
// Enderecos da RAM nesta unidade (MB V13 / fw A): preset ativo 0x80CA52, modo 0x80CA53 (0=LIVE, 1=PRESET). Leitura/escrita mem 4: offset = endereco - 0x834660.
export const LIVE = { MEM: 4, BASE: 0x834660, PRESET: 0x80CA52, MODE: 0x80CA53, STRUCT: 0x80CAB4, APPLIED: 0x80CA54, FS: 0x80CB2A };
export const liveOff = (a) => (a - LIVE.BASE) >>> 0;
export const irSlotAddr = (k) => MEM.IR_ADDR + k * MEM.IR_SECTOR;

// Preset de 16 bytes (hipotese do projeto cuvave-midi): [type,gain,tone,reverb,fb,volume,time,mix,mod,cab,irSec,delaySec,toneSec,?,?,?]
export const PRESET_FIELDS = ['type', 'gain', 'tone', 'reverb', 'feedback', 'volume', 'time', 'mix', 'modulation', 'cabinet', 'irSection', 'delaySection', 'toneSection'];
export function decodePresetBank(bytes) {
  if (bytes.length !== 48) throw new Error('banco deve ter 48 bytes');
  return PRESET_ORDER.map((name, i) => {
    const b = bytes.slice(i * 16, i * 16 + 16);
    const o = { name, raw: Array.from(b) };
    PRESET_FIELDS.forEach((f, k) => (o[f] = b[k]));
    return o;
  });
}

// Limites por campo (cuvave-midi/CubeControl). Offsets 13-15 sao preservados como estao (padding/desconhecidos).
export const PRESET_LIMITS = { type: 8, gain: 7, tone: 15, reverb: 15, feedback: 127, volume: 127, time: 31, mix: 118, modulation: 15, cabinet: 8, irSection: 1, delaySection: 1, toneSection: 1 };
export function validateBank(bytes) {
  const errors = [];
  if (!bytes || bytes.length !== 48) return { ok: false, errors: ['banco deve ter 48 bytes'] };
  PRESET_ORDER.forEach((name, i) => PRESET_FIELDS.forEach((f, k) => {
    const v = bytes[i * 16 + k];
    if (!Number.isInteger(v) || v < 0 || v > PRESET_LIMITS[f]) errors.push(`${name}.${f}=${v} fora de 0..${PRESET_LIMITS[f]}`);
  }));
  return { ok: errors.length === 0, errors };
}
export function encodePresetBank(presets) {
  const out = [];
  presets.forEach((p) => { const b = Array.from(p.raw); PRESET_FIELDS.forEach((f, k) => { if (p[f] !== undefined) b[k] = p[f]; }); out.push(...b); });
  return Uint8Array.from(out);
}
