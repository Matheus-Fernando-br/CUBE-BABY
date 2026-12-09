// Modo MODIFICADO (nivel A, gerenciado pelo computador): 8 slots em 3 paginas (toque 1-3, duplo 4-6, longo 7-8; o C longo e o tap tempo).
// A pedaleira so tem 3 presets (A/B/C). "Carregar pagina" grava 3 slots no banco A/B/C; os footswitches fisicos A/B/C
// continuam escolhendo entre os tres carregados. Toque/duplo/longo (pagina 1/2/3) so existem no simulador do dashboard.
import { PRESET_FIELDS, PRESET_ORDER, validateBank } from './protocol.js';

export const PAGES = [
  { page: 1, gesture: 'toque', slots: [1, 2, 3] },
  { page: 2, gesture: 'duplo toque', slots: [4, 5, 6] },
  { page: 3, gesture: 'toque longo', slots: [7, 8] }, // C longo = tap tempo (nao e slot): o preset C da pagina 3 fica como o original
];
export const pageOfSlot = (n) => Math.ceil(n / 3);
export const letterOfSlot = (n) => PRESET_ORDER[(n - 1) % 3];

// Campos do preset da pedaleira a partir do slot (escala nativa). Volume e secoes/padding vem do banco ORIGINAL.
export function slotToPresetBytes(slot, originalPreset16) {
  const b = Array.from(originalPreset16);
  const set = (f, v) => { b[PRESET_FIELDS.indexOf(f)] = v; };
  set('type', slot.type); set('gain', slot.gain); set('tone', slot.tone); set('reverb', slot.reverb);
  set('feedback', slot.delayFb); set('time', slot.delayTime); set('mix', slot.delayMix); set('modulation', slot.mod);
  set('cabinet', slot.irSlot);
  if (slot.volume !== null && slot.volume !== undefined) set('volume', slot.volume);
  return b;
}

export function buildBankForPage(profile, page, originalBank) {
  if (!profile || profile.slots?.length !== 8) throw new Error('perfil sem 8 slots');
  if (!originalBank || originalBank.length !== 48) throw new Error('banco original (lido da pedaleira) ausente');
  const ids = PAGES[page - 1]?.slots; if (!ids) throw new Error('pagina invalida: ' + page);
  const out = [];
  for (let i = 0; i < 3; i++) { const orig = originalBank.slice(i * 16, i * 16 + 16); out.push(...(ids[i] ? slotToPresetBytes(profile.slots[ids[i] - 1], orig) : orig)); }
  const bank = Uint8Array.from(out); const v = validateBank(bank);
  if (!v.ok) throw new Error('slot invalido para a pedaleira: ' + v.errors.join('; '));
  return bank;
}

// Qual pagina o gesto do simulador seleciona
export const pageOfGesture = (g) => ({ single: 1, double: 2, long: 3 }[g]);
