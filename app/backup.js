// Formato de backup versionado (JSON com campos binarios em base64 + SHA-256).
export const BACKUP_VERSION = 1;
const b64 = (u8) => (typeof btoa === 'function' ? btoa(String.fromCharCode(...u8)) : Buffer.from(u8).toString('base64'));
const unb64 = (s) => (typeof atob === 'function' ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(s, 'base64')));

async function sha256(u8) {
  const d = await crypto.subtle.digest('SHA-256', u8);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function buildBackup({ presetBank48 = null, irSectors = [], sysexLog = [], device = {}, diagnostics = {} }) {
  const missing = [];
  if (!presetBank48 || presetBank48.length !== 48) missing.push('banco de presets (48 bytes)');
  if (irSectors.length !== 8 || irSectors.some((s) => !s || s.length !== 4096)) missing.push('8 setores de IR (8 x 4096 bytes)');
  const body = {
    version: BACKUP_VERSION, createdAt: new Date().toISOString(), complete: missing.length === 0, missing,
    device, diagnostics, sysexLog,
    presetBank48: presetBank48 && b64(presetBank48),
    irSectors: irSectors.map((s) => s && b64(s)),
  };
  body.sha256 = await sha256(new TextEncoder().encode(JSON.stringify({ ...body, sha256: undefined })));
  return body;
}

export async function verifyBackup(b) {
  const { sha256: h, ...rest } = b;
  const calc = await sha256(new TextEncoder().encode(JSON.stringify({ ...rest, sha256: undefined })));
  if (calc !== h) return { ok: false, reason: 'SHA-256 não confere' };
  if (b.version !== BACKUP_VERSION) return { ok: false, reason: 'versão incompatível' };
  if (!b.complete) return { ok: false, reason: 'backup incompleto: ' + b.missing.join(', ') };
  if (unb64(b.presetBank48).length !== 48) return { ok: false, reason: 'banco de presets com tamanho errado' };
  return { ok: true };
}

export const bankFromBackup = (b) => unb64(b.presetBank48);
