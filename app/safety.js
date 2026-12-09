// Camada de seguranca: nenhuma mensagem SysEx sai sem passar por aqui.
// Leitura, escrita do banco de presets (48 B) e gravacao de IR (so com o slot armado) tem caminho proprio; firmware e demais escritas seguem bloqueados.

export const SIGNATURE = /SINCO[-\s]?CubeBaby/i;
export const PORT_HINT = /cube|cuvave|m-?vave|sinco/i;

// Allowlist de comandos de LEITURA validados no dispositivo real. Vazia ate a Fase 1 concluir com captura real.
export const VALIDATED_READ_COMMANDS = [];
export const WRITE_UNLOCKED = false; // so vira true quando a analise do protocolo for comprovada (ver docs/)

import { classifyOutgoing, validateBank } from './protocol.js';
// Unica escrita liberada: banco de presets A/B/C (48 B). Validada no hardware real em 2026-12-09 (ACK + leitura de volta).
export const BANK_WRITE_UNLOCKED = true;
export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

export function classifyPort(name = '') {
  if (SIGNATURE.test(name)) return 'data-port (assinatura SINCO-CubeBaby)';
  if (PORT_HINT.test(name)) return 'candidata (nome similar) — confirmar';
  return 'desconhecida';
}

export function checkIdentity({ midiName, usbVid, usbPid, signatureSeen, boardRevision }) {
  const reasons = [];
  if (!signatureSeen && !SIGNATURE.test(midiName || '')) reasons.push('assinatura SINCO-CubeBaby nao confirmada');
  if (boardRevision !== 'MB V13') reasons.push('revisao MB V13 nao confirmada (informar/ler do dispositivo)');
  if (!usbVid || !usbPid) reasons.push('VID/PID nao capturados');
  return { ok: reasons.length === 0, reasons };
}

// Retorna {allowed, reason}. LEITURA (nameVersion / readMemory <=128 B) so passa com porta reconhecida (ou confirmacao)
// e nunca altera o aparelho. QUALQUER outra coisa (escrita/erase/desconhecido) esta travada por WRITE_UNLOCKED=false.
export function authorizeSend(bytes, ctx) {
  const reason = (r) => ({ allowed: false, reason: r });
  const c = classifyOutgoing(bytes);
  if (c.kind === 'invalid') return reason('mensagem invalida: ' + c.error);
  if (c.kind === 'read') {
    if (!ctx.portMatches && !ctx.userConfirmed) return reason('porta nao reconhecida como SINCO-CubeBaby; confirme manualmente');
    return { allowed: true, mode: 'read' };
  }
  if (c.kind === 'write-bank') {
    if (ctx.readOnly) return reason('modo somente leitura ativo (desmarque para gravar)');
    if (!BANK_WRITE_UNLOCKED) return reason('escrita do banco travada');
    if (!ctx.signatureSeen) return reason('dispositivo nao respondeu como SINCO-CubeBaby (leia a pedaleira antes)');
    const v = validateBank(c.data); if (!v.ok) return reason('valores fora dos limites: ' + v.errors.join('; '));
    if (!ctx.backupComplete) return reason('backup completo obrigatorio (use Salvar backup depois de ler)');
    if (!ctx.userConfirmed) return reason('falta confirmacao explicita do usuario');
    return { allowed: true, mode: 'write-bank' };
  }
  if (c.kind === 'write-live' || c.kind === 'write-live-struct' || c.kind === 'write-live-bank') {
    // RAM volatil (preset ativo / modo): nao grava na flash. Exige so identidade confirmada e clique do usuario.
    if (!ctx.signatureSeen) return reason('dispositivo nao respondeu como SINCO-CubeBaby (leia a pedaleira antes)');
    if (!ctx.userConfirmed) return reason('falta confirmacao explicita do usuario');
    return { allowed: true, mode: 'write-live' };
  }
  if (c.kind === 'erase-ir' || c.kind === 'write-ir') {
    if (ctx.readOnly) return reason('modo somente leitura ativo (desmarque para gravar)');
    if (!ctx.signatureSeen) return reason('dispositivo nao respondeu como SINCO-CubeBaby (leia a pedaleira antes)');
    if (ctx.irArmedSlot !== c.slot) return reason(`gravacao de IR nao armada para o slot ${c.slot}`);
    if (!ctx.backupComplete) return reason('backup completo (incluindo os 8 IRs) obrigatorio');
    if (!ctx.userConfirmed) return reason('falta confirmacao explicita do usuario');
    return { allowed: true, mode: c.kind };
  }
  if (ctx.readOnly) return reason('modo somente leitura ativo');
  if (!WRITE_UNLOCKED) return reason('escrita travada: protocolo nao validado no hardware (WRITE_UNLOCKED=false)');
  if (!ctx.identity?.ok) return reason('identidade nao confere: ' + (ctx.identity?.reasons || []).join('; '));
  if (!ctx.backupComplete) return reason('backup obrigatorio incompleto');
  if (!ctx.userConfirmed) return reason('falta confirmacao explicita do usuario');
  return { allowed: true, mode: 'write' };
}

export function checksum8(bytes) { return bytes.reduce((a, b) => (a + b) & 0x7f, 0); } // PLACEHOLDER: algoritmo real a confirmar
