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
    fidelity: null /* 0..100: quao proxima do efeito real; null = nativo/nao se aplica */, measure: null /* {rmsDb, peakDb, at} */,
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

const EXAMPLE_9 = [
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

// 8 slots: A/B/C do toque, A/B/C do duplo toque, A (oitavador) e B (wah) do toque longo; o C longo e o tap tempo (nao e slot).
export const EXAMPLE_PRESETS = [2, 3, 4, 5, 6, 7, 0, 1].map((i) => EXAMPLE_9[i]);
export const SLOT_COUNT = 8;

// Nomes dos 9 preamps (fonte: listagem de varejo). A ORDEM em relacao ao indice 0..8 NAO esta confirmada: ajuste ouvindo.
export const PREAMP_NAMES = ['US Gold 50 B', 'UK Gold Clean', 'Cali MK3 Clean', 'Power-Zone Dist', 'Power-Zone Clean', 'US Gold 100 Clean', 'Cali JP A', 'Cali JP B', 'Gas Station Clean'];

// Aproximacoes dos efeitos que o DSP NAO tem. "fidelity" e honesta: 0 = nada a ver, 100 = nativo.
export const APPROX_SLOTS = [
  { name: 'Fuzz (aprox.)', category: 'aproximação', reservedEffect: 'fuzz', fidelity: 55, type: 3, gain: 7, tone: 7, mod: 8, reverb: 2, color: '#ff8a65', description: 'Preamp de alto ganho com ganho no máximo. Não é fuzz de verdade (sem a compressão e o "gating" típicos). Ajuste o TYPE ouvindo.' },
  { name: 'Wah parado (aprox.)', category: 'aproximação', reservedEffect: 'wah', fidelity: 20, type: 2, gain: 4, tone: 13, mod: 8, reverb: 3, color: '#ffd54f', description: 'TONE alto simula um wah "travado" na posição aberta. Não existe varredura com pedal.' },
  { name: 'Compressor (aprox.)', category: 'aproximação', reservedEffect: 'compressor', fidelity: 25, type: 1, gain: 3, tone: 9, mod: 8, reverb: 2, color: '#81c784', description: 'Ganho baixo/médio no preamp comprime levemente. Não há compressor ou limitador.' },
  { name: 'Noise gate (nenhum)', category: 'aproximação', reservedEffect: 'gate', fidelity: 5, type: 1, gain: 2, tone: 8, mod: 8, reverb: 0, irSlot: 2, color: '#90a4ae', description: 'Não existe gate. Menos ganho + IR escuro reduzem o chiado; para gate real use pedal externo.' },
  { name: 'Flanger (aprox.)', category: 'aproximação', reservedEffect: 'flanger', fidelity: 35, type: 1, gain: 3, tone: 8, mod: 11, delayTime: 3, delayFb: 80, delayMix: 70, reverb: 2, color: '#4dd0e1', description: 'Phaser + delay curtíssimo com muito feedback imita o "jato". Resultado diferente de um flanger real.' },
  { name: 'Tremolo (nenhum)', category: 'aproximação', reservedEffect: 'tremolo', fidelity: 10, type: 1, gain: 2, tone: 9, mod: 3, reverb: 3, color: '#ba68c8', description: 'Não existe tremolo. Chorus raso dá só um leve movimento.' },
  { name: 'Oitavador (nenhum)', category: 'aproximação', reservedEffect: 'octaver', fidelity: 5, type: 1, gain: 5, tone: 6, mod: 8, reverb: 2, color: '#f06292', description: 'Sem oitavador no DSP. Alternativa real: pedal oitavador externo antes do IN.' },
  { name: 'Boost limpo', category: 'nativo', fidelity: null, type: 1, gain: 6, tone: 9, mod: 8, reverb: 2, volume: 110, color: '#7aa2ff', description: 'Nativo: preamp limpo com ganho e volume altos para solos.' },
  { name: 'Pad ambiente', category: 'nativo', fidelity: null, type: 1, gain: 2, tone: 8, mod: 11, delayTime: 18, delayFb: 70, delayMix: 60, reverb: 13, color: '#4aa3ff', description: 'Nativo: limpo com phaser, delay longo e muito reverb.' },
];
export const APPROX_8 = [0, 2, 4, 7, 8, 5, 6, 1].map((i) => APPROX_SLOTS[i]);
// Biblioteca inicial de efeitos (todos os disponiveis para escolher em cada slot)
export const EFFECT_SEED = [...EXAMPLE_9, ...APPROX_SLOTS];
export function newEffect(patch = {}) { const { slot, ...rest } = newSlot(1); return { ...rest, name: 'Novo efeito', ...patch }; }
