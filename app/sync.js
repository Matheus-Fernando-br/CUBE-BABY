// Sincronizacao opcional com a API (MongoDB): biblioteca de efeitos e perfis. Sem configuracao, tudo continua so no localStorage.
const CFG_KEY = 'cubebaby.api.config';
export const SYNC_KEYS = ['cubebaby.effects.v1', 'cubebaby.profiles.v2', 'cubebaby.irlib.v1', 'cubebaby.irnames.v1'];
export const DEFAULT_URL = 'https://cubebaby-api.onrender.com';
export const getCfg = () => { try { const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); return c && c.key ? { url: (c.url || DEFAULT_URL).replace(/\/$/, ''), key: c.key } : null; } catch { return null; } };
export const setCfg = (url, key) => localStorage.setItem(CFG_KEY, JSON.stringify({ url, key }));
const call = async (cfg, method, key, body, timeout = 8000) => {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(`${cfg.url}/api/kv/${encodeURIComponent(key)}`, { method, signal: ctl.signal, headers: { 'x-api-key': cfg.key, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error('API ' + r.status); return await r.json();
  } finally { clearTimeout(t); }
};
export const status = { state: 'desligada', msg: '' };
let pushing = null; const raw = localStorage.setItem.bind(localStorage);
// Puxa do servidor (o servidor manda); se ainda nao existe la, envia o que ha localmente.
export async function pullAll(onChange) {
  const cfg = getCfg(); if (!cfg) { status.state = 'desligada'; return false; }
  let changed = false;
  try {
    for (const k of SYNC_KEYS) {
      const r = await call(cfg, 'GET', k); const local = localStorage.getItem(k);
      if (r.value && r.value !== local) { raw(k, r.value); changed = true; }
      else if (!r.value && local) await call(cfg, 'PUT', k, { value: local });
    }
    status.state = 'ligada'; status.msg = 'sincronizado ' + new Date().toLocaleTimeString();
  } catch (e) { status.state = 'erro'; status.msg = e.message; }
  if (changed && onChange) onChange(); return changed;
}
// Cada gravacao local das chaves sincronizadas e enviada ao servidor (com pequeno atraso para juntar alteracoes).
localStorage.setItem = function (k, v) {
  raw(k, v);
  if (!SYNC_KEYS.includes(k)) return; const cfg = getCfg(); if (!cfg) return;
  clearTimeout(pushing); pushing = setTimeout(async () => { try { await call(cfg, 'PUT', k, { value: v }); status.state = 'ligada'; status.msg = 'enviado ' + new Date().toLocaleTimeString(); } catch (e) { status.state = 'erro'; status.msg = e.message; } }, 900);
};
