// Camada de seguranca: nenhuma mensagem SysEx sai sem passar por aqui.
// Estado atual: o protocolo NAO foi validado em hardware => escrita e envio ficam bloqueados.

export const SIGNATURE = /SINCO[-\s]?CubeBaby/i;
export const PORT_HINT = /cube|cuvave|m-?vave|sinco/i;

// Allowlist de comandos de LEITURA validados no dispositivo real. Vazia ate a Fase 1 concluir com captura real.
export const VALIDATED_READ_COMMANDS = [];
export const WRITE_UNLOCKED = false; // so vira true quando a analise do protocolo for comprovada (ver docs/)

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

// Retorna {allowed, reason}. Qualquer envio exige: allowlist, identidade, backup completo, confirmacao do usuario.
export function authorizeSend(bytes, ctx) {
  const reason = (r) => ({ allowed: false, reason: r });
  if (ctx.readOnly) return reason('modo somente leitura ativo');
  if (!ctx.identity?.ok) return reason('identidade do dispositivo nao confere: ' + (ctx.identity?.reasons || []).join('; '));
  const key = hex(bytes);
  const isRead = VALIDATED_READ_COMMANDS.includes(key);
  if (!isRead && !WRITE_UNLOCKED) return reason('comando nao esta na allowlist de leitura validada e a escrita esta travada');
  if (!isRead) {
    if (!ctx.backupComplete) return reason('backup obrigatorio incompleto');
    if (!ctx.userConfirmed) return reason('falta confirmacao explicita do usuario');
  }
  return { allowed: true };
}

export function checksum8(bytes) { return bytes.reduce((a, b) => (a + b) & 0x7f, 0); } // PLACEHOLDER: algoritmo real a confirmar
