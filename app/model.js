// Modelo logico dos parametros e catalogo de efeitos da Cube Baby MB V13.
// Fonte: dossie tecnico. Nada aqui afirma efeitos nao documentados.

export const PREAMP_TYPES = 9; // 2 Clean, 3 Overdrive, 4 Distortion (ordem exata a confirmar no dispositivo)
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

export function newSlot(i = 1) {
  return {
    slot: i, name: `Slot ${i}`, description: '', category: 'geral', color: '#4aa3ff',
    type: 1, gain: 5, tone: 7, mod: 7, delayTime: 0, delayFb: 0, delayMix: 0, reverb: 0,
    irSlot: 0 /* 0 = bypass */, volume: null /* null = nao enviar (knob fisico manda) */,
    reservedEffect: null, // ex.: 'octaver' (nao nativo) -> aviso
    footswitch: { A: 'toggle:irReverb', B: 'toggle:delayMod', C: 'toggle:toneAmp' },
  };
}

export function validateSlot(s) {
  const issues = [];
  const r = (k, lo, hi) => { if (!Number.isInteger(s[k]) || s[k] < lo || s[k] > hi) issues.push(`${k} fora de ${lo}..${hi}`); };
  r('type', 1, PREAMP_TYPES); r('gain', 0, 15); r('tone', 0, 15); r('mod', 0, 15);
  r('delayTime', 0, 15); r('delayFb', 0, 15); r('delayMix', 0, 15); r('reverb', 0, 15); r('irSlot', 0, IR_SLOTS);
  if (s.volume !== null && s.volume !== undefined) r('volume', 0, 15);
  if (s.reservedEffect && !effectStatus(s.reservedEffect).native) issues.push(`aviso: "${s.reservedEffect}" não disponível nativamente`);
  if (s.irSlot > 0) issues.push('aviso: IR ativo — em amplificador de guitarra real use IR em OFF (dupla simulação de gabinete)');
  return issues;
}
// A escala 0..15 e HIPOTESE (o mod usa 0..15 segundo o CubeSuite); demais faixas a confirmar via leitura.

export const EXAMPLE_PRESETS = [
  { name: 'Oitavador (reservado)', category: 'reservado', reservedEffect: 'octaver', type: 2, gain: 6, tone: 8, description: 'Octaver não existe no DSP; slot reservado/aproximação por drive + IR.' },
  { name: 'Wah (reservado)', category: 'reservado', reservedEffect: 'wah', type: 3, gain: 7, tone: 11, description: 'Wah não existe no DSP; TONE alto como aproximação estática.' },
  { name: 'Chorus cristalino', category: 'clean', type: 1, gain: 3, tone: 8, mod: 3, reverb: 4 },
  { name: 'Phaser setentista', category: 'clean', type: 2, gain: 4, tone: 7, mod: 12, reverb: 3 },
  { name: 'Delay ambiente', category: 'ambiente', type: 1, gain: 3, tone: 8, delayTime: 9, delayFb: 7, delayMix: 6, reverb: 7 },
  { name: 'Reverb grande', category: 'ambiente', type: 1, gain: 2, tone: 7, reverb: 13 },
  { name: 'Lead completo', category: 'lead', type: 8, gain: 11, tone: 9, mod: 7, delayTime: 6, delayFb: 5, delayMix: 5, reverb: 5, irSlot: 2 },
  { name: 'Rock crunch', category: 'rock', type: 5, gain: 8, tone: 8, reverb: 3, irSlot: 1 },
  { name: 'Texturas psicodélicas', category: 'ambiente', type: 2, gain: 5, tone: 6, mod: 14, delayTime: 11, delayFb: 9, delayMix: 7, reverb: 11 },
];
