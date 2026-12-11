// Modo MODIFICADO: 12 efeitos em 2 paginas, escolhidos pelos pedais (o site le os footswitches e manda o som).
// A pedaleira so tem 3 presets (A/B/C): o efeito atual vai para os TRES (so na RAM, nunca na flash). Assim qualquer
// troca de preset que o firmware faca sozinho ao pisar soa igual, e o site so troca o som quando o gesto se confirma.
import { PRESET_FIELDS, validateBank } from './protocol.js';
import { SLOT_COUNT } from './model.js';
import { SLOTS_PER_PAGE, PAGE_COUNT, slotFor, GESTURES } from './fsm.js';

export const PAGES = Array.from({ length: PAGE_COUNT }, (_, i) => ({ page: i + 1, slots: ['A', 'B'].flatMap((k) => GESTURES.map((g) => slotFor(i + 1, k, g))) }));
export const pageOfSlot = (n) => Math.ceil(n / SLOTS_PER_PAGE);

// Campos do preset da pedaleira a partir do slot (escala nativa). Volume, IR (se null) e padding vem do preset ORIGINAL A.
export function slotToPresetBytes(slot, originalPreset16) {
  const b = Array.from(originalPreset16);
  const set = (f, v) => { b[PRESET_FIELDS.indexOf(f)] = v; };
  set('type', slot.type); set('gain', slot.gain); set('tone', slot.tone); set('reverb', slot.reverb);
  set('feedback', slot.delayFb); set('time', slot.delayTime); set('mix', slot.delayMix); set('modulation', slot.mod);
  if (slot.irSlot !== null && slot.irSlot !== undefined) set('cabinet', slot.irSlot);
  if (slot.volume !== null && slot.volume !== undefined) set('volume', slot.volume);
  return b;
}

// Banco PERMANENTE para usar a pedaleira sem computador: um efeito do perfil em cada pedal (A, B, C).
// picks = [n do pedal A, n do pedal B, n do pedal C] (1..12). Cada preset herda volume/IR/secoes do preset original do mesmo pedal.
export function buildPersistentBank(profile, picks, originalBank) {
  if (!profile || profile.slots?.length !== SLOT_COUNT) throw new Error(`perfil sem ${SLOT_COUNT} efeitos`);
  if (!originalBank || originalBank.length !== 48) throw new Error('banco original (lido da pedaleira) ausente');
  if (!Array.isArray(picks) || picks.length !== 3) throw new Error('escolha um efeito para cada pedal (A, B e C)');
  const out = [];
  picks.forEach((n, p) => {
    const s = profile.slots[n - 1]; if (!s) throw new Error(`efeito invalido no pedal ${'ABC'[p]}: ${n}`);
    if (s.empty) throw new Error(`o efeito escolhido para o pedal ${'ABC'[p]} esta vazio`);
    out.push(...slotToPresetBytes(s, originalBank.slice(p * 16, p * 16 + 16)));
  });
  const bank = Uint8Array.from(out); const v = validateBank(bank);
  if (!v.ok) throw new Error('efeito invalido para a pedaleira: ' + v.errors.join('; '));
  return bank;
}

export function buildBankForSlot(profile, n, originalBank) {
  if (!profile || profile.slots?.length !== SLOT_COUNT) throw new Error(`perfil sem ${SLOT_COUNT} efeitos`);
  if (!originalBank || originalBank.length !== 48) throw new Error('banco original (lido da pedaleira) ausente');
  const s = profile.slots[n - 1]; if (!s) throw new Error('efeito invalido: ' + n); if (s.empty) throw new Error('slot vazio: ' + n);
  const one = slotToPresetBytes(s, originalBank.slice(0, 16));
  const bank = Uint8Array.from([...one, ...one, ...one]); const v = validateBank(bank);
  if (!v.ok) throw new Error('efeito invalido para a pedaleira: ' + v.errors.join('; '));
  return bank;
}
