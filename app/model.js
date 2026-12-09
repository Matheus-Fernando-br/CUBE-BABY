// Modelo logico dos parametros e catalogo de efeitos da Cube Baby MB V13.
// Fonte: dossie tecnico. Nada aqui afirma efeitos nao documentados.

export const PREAMP_TYPES = 9; // indices 0..8 (nomes exatos a confirmar no dispositivo)
export const IR_SLOTS = 8;     // + bypass

export const MOD_RANGES = { chorus: [0, 6], off: [7, 8], phaser: [9, 15] }; // CubeSuite (dossie)
export const modKind = (v) => (v <= 6 ? 'chorus' : v <= 8 ? 'off' : 'phaser');

export const NATIVE_EFFECTS = {
  preamp: { native: true, note: '9 modelos (TYPE)' },
  chorus: { native: true, note: 'MOD metade esquerda' },
  phaser: { native: true, note: 'MOD metade direita' },
  delay: { native: true, note: 'TIME / FB / MIX' },
  reverb: { native: true, note: 'REVERB (mix+decaimento combinados)' },
  irCab: { native: true, note: '8 slots + bypass' },
  tuner: { native: true, note: 'cromatico, muta a saida' },
  octaver: { native: false },
  wah: { native: false },
  compressor: { native: false },
  gate: { native: false },
  flanger: { native: false },
  tremolo: { native: false },
  fuzz: { native: false },
};

export const ALTERNATIVES = [
  'Mapear um IR ou preset aproximado',
  'Controlar um pedal externo (futuro hardware compativel)',
  'Processar no computador (separado do audio interno da pedaleira)',
  'Deixar o slot reservado para expansao futura',
];

export const effectStatus = (id) => {
  const e = NATIVE_EFFECTS[id];
  if (!e) return { native: false, label: 'desconhecido' };
  return e.native ? { native: true, label: 'nativo' } : { native: false, label: 'não disponível nativamente', alternatives: ALTERNATIVES };
};

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

// Escalas NATIVAS da pedaleira (validadas lendo/gravando o banco real): type 0..8, gain 0..7, tone/reverb/mod 0..15,
// time 0..31, feedback 0..127, mix 0..118, volume 0..127, cabinet(irSlot) 0..8 (0 = IR desligado).
export const SLOT_FIELDS = [
  ['type', 'Preamp', 0, 8], ['gain', 'Ganho', 0, 7], ['tone', 'Tom', 0, 15], ['mod', 'Modulação', 0, 15],
  ['delayTime', 'Delay · tempo', 0, 31], ['delayFb', 'Delay · feedback', 0, 127], ['delayMix', 'Delay · mix', 0, 118],
  ['reverb', 'Reverb', 0, 15], ['irSlot', 'Gabinete IR', 0, 8],
];
export const VOLUME_RANGE = [0, 127];

export function newSlot(i = 1) {
  return {
    slot: i, name: `Slot ${i}`, description: '', category: 'geral', color: '#7aa2ff',
    type: 1, gain: 3, tone: 8, mod: 8, delayTime: 0, delayFb: 0, delayMix: 0, reverb: 0,
    irSlot: 0 /* 0 = IR desligado */, volume: null /* null = manter o volume original do preset */,
    reservedEffect: null, // ex.: 'octaver' (nao nativo) -> aviso
  };
}

export function validateSlot(s) {
  const issues = [];
  for (const [k, , lo, hi] of SLOT_FIELDS) if (!Number.isInteger(s[k]) || s[k] < lo || s[k] > hi) issues.push(`${k} fora de ${lo}..${hi}`);
  if (s.volume !== null && s.volume !== undefined && (!Number.isInteger(s.volume) || s.volume < 0 || s.volume > 127)) issues.push('volume fora de 0..127');
  if (s.reservedEffect && !effectStatus(s.reservedEffect).native) issues.push(`aviso: "${s.reservedEffect}" não disponível nativamente`);
  if (s.irSlot > 0) issues.push('aviso: IR ativo — em amplificador de guitarra real use IR em 0 (dupla simulação de gabinete)');
  return issues;
}

// Converte slot de perfil antigo (escala hipotetica 0..15, type 1..9) para a escala nativa.
export function migrateLegacySlot(s) {
  const sc = (v, hi) => clamp((v / 15) * hi, 0, hi);
  return { ...s, type: clamp((s.type ?? 1) - 1, 0, 8), gain: sc(s.gain ?? 3, 7), tone: clamp(s.tone ?? 8, 0, 15), mod: clamp(s.mod ?? 8, 0, 15),
    delayTime: sc(s.delayTime ?? 0, 31), delayFb: sc(s.delayFb ?? 0, 127), delayMix: sc(s.delayMix ?? 0, 118), reverb: clamp(s.reverb ?? 0, 0, 15),
    irSlot: clamp(s.irSlot ?? 0, 0, 8), volume: s.volume == null ? null : sc(s.volume, 127) };
}

export const EXAMPLE_PRESETS = [
  { name: 'Oitavador (reservado)', category: 'reservado', reservedEffect: 'octaver', type: 2, gain: 4, tone: 9, description: 'Octaver não existe no DSP; slot reservado/aproximação por drive.' },
  { name: 'Wah (reservado)', category: 'reservado', reservedEffect: 'wah', type: 3, gain: 5, tone: 12, description: 'Wah não existe no DSP; TONE alto como aproximação estática.' },
  { name: 'Chorus cristalino', category: 'clean', type: 1, gain: 2, tone: 9, mod: 3, reverb: 4 },
  { name: 'Phaser setentista', category: 'clean', type: 2, gain: 3, tone: 8, mod: 12, reverb: 3 },
  { name: 'Delay ambiente', category: 'ambiente', type: 1, gain: 2, tone: 9, delayTime: 14, delayFb: 60, delayMix: 55, reverb: 7 },
  { name: 'Reverb grande', category: 'ambiente', type: 1, gain: 1, tone: 8, reverb: 13 },
  { name: 'Lead completo', category: 'lead', type: 7, gain: 6, tone: 10, mod: 8, delayTime: 9, delayFb: 45, delayMix: 45, reverb: 5, irSlot: 2 },
  { name: 'Rock crunch', category: 'rock', type: 4, gain: 5, tone: 9, reverb: 3, irSlot: 1 },
  { name: 'Texturas psicodélicas', category: 'ambiente', type: 2, gain: 3, tone: 7, mod: 14, delayTime: 20, delayFb: 80, delayMix: 65, reverb: 11 },
];
