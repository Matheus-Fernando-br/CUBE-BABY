import { MidiLink } from './midi.js';
import { FootswitchFSM, MODES, GESTURE_SLOT } from './fsm.js';
import { pullAll, getCfg, setCfg, status as syncStatus, DEFAULT_URL } from './sync.js';
import { ProfileStore, EffectLibrary, slotFromEffect } from './store.js';
import { TapTempo, delayStepFromMs, msFromDelayStep } from './tap.js';
import { LevelMeter, fmtDb } from './meter.js';
import { PitchListener } from './tuner.js';
import { validateSlot, NATIVE_EFFECTS, effectStatus, ALTERNATIVES, modKind, SLOT_FIELDS } from './model.js';
import { buildBankForPage, pageOfSlot, PAGES } from './modified.js';
import { parseWav, validateIr, convertIr } from './ir.js';
import { buildBackup, verifyBackup, bankFromBackup } from './backup.js';
import { decodePresetBank, encodePresetBank, validateBank, PRESET_FIELDS, PRESET_LIMITS, PRESET_ORDER } from './protocol.js';

const $ = (id) => document.getElementById(id);
const logLines = [];
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg; $('toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3800);
}
function log(kind, msg) {
  const line = `${new Date().toISOString().slice(11, 23)} ${kind.toUpperCase().padEnd(5)} ${msg}`;
  logLines.push(line);
  const d = document.createElement('div'); d.className = kind; d.textContent = line; $('log').appendChild(d); $('log').scrollTop = 1e9;
  if (kind === 'block' && !msg.startsWith('ENVIO BLOQUEADO')) toast(msg, 'bad');
}
// ---------- abas ----------
function moveInk() { const b = document.querySelector('#tabs button.on'), ink = document.querySelector('#tabs .ink'); if (b) { ink.style.left = b.offsetLeft + 'px'; ink.style.width = b.offsetWidth + 'px'; } }
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === b.dataset.v));
  moveInk(); window.scrollTo({ top: 0, behavior: 'smooth' });
}));
const goTab = (v) => document.querySelector(`#tabs button[data-v="${v}"]`)?.click();
document.querySelectorAll('.sidebtn').forEach((b) => (b.onclick = () => {
  document.body.dataset.page = b.dataset.page; document.querySelectorAll('.sidebtn').forEach((x) => x.classList.toggle('on', x === b));
  if (b.dataset.page === 'cfg') setTimeout(moveInk, 40); window.scrollTo({ top: 0 });
}));
window.addEventListener('resize', moveInk);

await Promise.race([pullAll(), new Promise((r) => setTimeout(r, 3500))]); // traz a biblioteca do banco antes de montar a tela
const store = new ProfileStore();
const lib = new EffectLibrary(); let selFx = lib.items[0]?.id;
const tapper = new TapTempo();
const link = new MidiLink(log);
let profileId = store.profiles[0].id, selSlot = 1, lastIr = null;

// ---------- FSM ----------
const fsm = new FootswitchFSM({}, (ev) => {
  log('info', 'FSM ' + JSON.stringify(ev));
  if (ev.type === 'mode') { renderMode(); syncPedalToMode(); }
  if (ev.type === 'tuner') (ev.active ? openTuner() : closeModal());
  if (ev.type === 'tap') tapTick();
  if (ev.type === 'tap-mode') { if (ev.active) tapper.reset(); toast(ev.active ? 'Tap tempo LIGADO: toque em C no ritmo; A ou B sai' : 'Tap tempo desligado (efeito continua)', 'ok'); renderDash(); }
  if (ev.type === 'slot') { selSlot = ev.slot; renderSlots(); renderEditor(); renderPageBar(); if (fsm.mode === MODES.MODIFICADO) { if (engineOn) engineSlot(ev); else pageSelected(pageOfSlot(ev.slot)); } }
});
setInterval(() => fsm.tick(performance.now()), 10);
const applyTiming = () => { fsm.t.debounceMs = +$('tDeb').value; fsm.t.doubleMs = +$('tDbl').value; fsm.t.longMs = +$('tLong').value; };
['tDeb', 'tDbl', 'tLong'].forEach((i) => $(i).addEventListener('change', applyTiming));
document.querySelectorAll('.fsw').forEach((b) => {
  const k = b.dataset.k;
  const down = (e) => { e.preventDefault(); fsm.press(k, performance.now()); };
  const up = () => fsm.release(k, performance.now());
  b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up); b.addEventListener('pointerleave', () => fsm.sw[k].down && up());
});
// Animacao de troca de modo (simulacao no dashboard): varredura A->B->C e carregador piscando 2x (verde = Modificado, vermelho = Original)
let ledAnim = 0, lastShownMode = fsm.mode;
async function playModeChange(toMod) {
  const id = ++ledAnim, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), L = [...document.querySelectorAll('#pedalviz .led[data-l]')], ch = $('ledCharge');
  const cls = toMod ? 'g' : 'r'; ch.className = 'led charge';
  for (let rep = 0; rep < 2; rep++) {
    for (const l of L) { if (id !== ledAnim) return; l.classList.add('on'); await sleep(70); l.classList.remove('on'); }
    ch.classList.add(cls); await sleep(110); ch.classList.remove(cls); await sleep(80);
  }
  if (id === ledAnim) ch.className = 'led charge';
}
function renderMode() {
  const m = fsm.mode === MODES.MODIFICADO;
  $('mbTitle').textContent = m ? 'Modo MODIFICADO — 8 slots em 3 páginas' : 'Modo ORIGINAL — os 3 presets de fábrica A/B/C';
  $('mbText').textContent = m ? 'Toque = slots 1–3 · duplo toque = 4–6 · toque longo: A oitavador, B wah, C tap tempo. Cada página grava seus slots nos presets A/B/C; seus presets originais ficam guardados.' : 'Aqui você mexe direto nos 3 presets reais da pedaleira, como no software oficial. Nada de slots neste modo.';
  $('mbSteps').innerHTML = (m ? ['Configuração › Conexão: detectar, ler, salvar backup', 'Configuração › Pedaleira: crie e edite efeitos', 'Configuração › Editor de slots: escolha o efeito de cada slot e carregue na pedaleira'] : ['Configuração › Conexão: detectar, ler, salvar backup', 'Desligue "Somente leitura"', 'Configuração › Pedaleira: edite A/B/C · IR: gabinetes']).map((x) => `<li>${x}</li>`).join('');
  const act = document.querySelector('#tabs button.on'); if (act?.dataset.only && act.dataset.only !== fsm.mode) goTab('conn');
  if (fsm.mode !== lastShownMode) { lastShownMode = fsm.mode; playModeChange(m); }
  document.body.dataset.mode = fsm.mode;
  renderSlots(); renderPageBar(); renderPedalState(); renderDash();
}
$('modeSeg').querySelectorAll('button').forEach((b) => (b.onclick = () => setMode(b.dataset.m)));

// ---------- Modo MODIFICADO na pedaleira (nível A: grava 3 slots em A/B/C) ----------
const ORIG_KEY = 'cubebaby.originalBank.v1';
const getOriginal = () => { try { const o = JSON.parse(localStorage.getItem(ORIG_KEY)); return o && o.bank?.length === 48 ? { bank: Uint8Array.from(o.bank), at: o.at } : null; } catch { return null; } };
const saveOriginal = (bank) => localStorage.setItem(ORIG_KEY, JSON.stringify({ bank: Array.from(bank), at: new Date().toISOString() }));
let loadedPage = null, writing = false, pendingPage = null;
function renderPedalState() {
  const o = getOriginal();
  $('pedalState').textContent = !lastRead ? 'Pedaleira não lida: o modo vale só no dashboard até você ler (aba Pedaleira).'
    : (loadedPage ? `Pedaleira com a página ${loadedPage} (slots ${PAGES[loadedPage - 1].slots.join('-')} em A/B/C). ` : 'Pedaleira com o banco original. ') + (o ? `Original guardado em ${o.at.slice(0, 16).replace('T', ' ')}.` : 'Sem banco original guardado.');
  $('btnLoadPage').disabled = !lastRead;
}
function renderPageBar() {
  const p = store.get(profileId); if (!p) return;
  $('pageBar').innerHTML = PAGES.map((pg) => `<div class="page ${pageOfSlot(selSlot) === pg.page ? 'sel' : ''} ${loadedPage === pg.page ? 'loaded' : ''}" data-p="${pg.page}"><b>Página ${pg.page} · ${pg.gesture}</b><span>${pg.slots.map((n, i) => 'ABC'[i] + ': ' + p.slots[n - 1].name).join(' · ')}</span></div>`).join('');
  $('pageBar').querySelectorAll('.page').forEach((el) => (el.onclick = () => { selSlot = PAGES[+el.dataset.p - 1].slots[0]; renderSlots(); renderEditor(); renderPageBar(); pageSelected(+el.dataset.p); }));
}
function pageSelected(page) {
  if (fsm.mode !== MODES.MODIFICADO) return;
  if ($('autoApply').checked && lastRead) { if (writing) { pendingPage = page; return; } loadPage(page, true); }
  else if (lastRead) toast(`Página ${page} selecionada. Clique em "Carregar página na pedaleira".`);
}
// Modificado NAO grava na flash: o banco A/B/C da pagina vai so para a RAM da pedaleira. Ao desligar, volta o banco de fabrica.
async function ramBank(bank, page) {
  await link.setRamBank(bank); loadedPage = page; renderPageBar(); renderPedalState();
  if (!engineOn && live && live.preset <= 2 && live.mode === 1) { // reaplica o preset ativo com o banco novo
    const p = live.preset; busy++; try { await link.setLive('preset', 0xff); live = await link.setLive('preset', p); markLive(); } finally { busy--; }
  }
}
async function loadPage(page, auto = false) {
  const o = getOriginal();
  if (!o) { toast('Leia a pedaleira antes: o banco original é guardado na leitura.', 'bad'); return false; }
  if (!pedalReady()) return false;
  let bank; try { bank = buildBankForPage(store.get(profileId), page, o.bank); } catch (e) { log('block', e.message); return false; }
  writing = true;
  try {
    await withProgress('Carregando página ' + page, 3, async (say) => { say('enviando os slots à pedaleira (só RAM)'); await ramBank(bank, page); }, 'Página ' + page + ' ativa na pedaleira');
    log('info', `Página ${page} carregada só na RAM (flash intacta; ao desligar volta o original).`);
  } catch (e) { log('block', 'Falha ao carregar página: ' + e.message); writing = false; return false; }
  writing = false;
  if (pendingPage && pendingPage !== page) { const n = pendingPage; pendingPage = null; loadPage(n, true); } else pendingPage = null;
  return true;
}
async function restoreOriginal() {
  const o = getOriginal(); if (!o) { toast('Não há banco original guardado. Use Restaurar backup.', 'bad'); return false; }
  if (!pedalReady()) return false;
  try { await withProgress('Voltando ao original', 3, async (say) => { say('restaurando A/B/C na RAM'); await ramBank(o.bank, null); }, 'Pedaleira no modo ORIGINAL'); return true; }
  catch (e) { log('block', 'Falha ao restaurar: ' + e.message); return false; }
}
// ---- Controle pelos pedais (Modificado): o site le os footswitches e troca de pagina/slot ----
let engineOn = false;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function engineLoop() {
  let n = 0;
  while (engineOn) {
    if (busy || link.waiter) { await sleepMs(30); continue; }
    try {
      busy++; const fs = await link.readFs(); const now = performance.now();
      for (const k of ['A', 'B', 'C']) { if (fs[k] && !fsm.sw[k].down) fsm.press(k, now); else if (!fs[k] && fsm.sw[k].down) fsm.release(k, now); }
      if (++n % 12 === 0) { live = await link.readLive(true); markLive(); }
    } catch { /* falha momentanea */ } finally { busy--; }
    await sleepMs(35);
  }
}
async function engineSlot(ev) {
  const page = pageOfSlot(ev.slot), o = getOriginal(); if (!o) return;
  busy++;
  try {
    const needLoad = loadedPage !== page;
    if (needLoad) await ramBank(buildBankForPage(store.get(profileId), page, o.bank), page);
    if (ev.gesture !== 'single' || needLoad) { live = await link.setLive('preset', 'ABC'.indexOf(ev.key)); markLive(); }
    log('info', `Slot ${ev.slot} (${store.get(profileId).slots[ev.slot - 1].name}) ativo.`); renderDash();
  } catch (e) { log('block', 'Falha ao trocar de slot: ' + e.message); } finally { busy--; }
}
async function setEngine(on) {
  if (on === engineOn) return;
  if (on) {
    if (!pedalReady()) return; if (!getOriginal()) return toast('Leia a pedaleira antes (Configuração › Conexão).', 'bad');
    // espera terminar a carga de pagina/escrita em andamento (antes o clique se perdia)
    $('engToggle').disabled = true; for (let t = 0; t < 200 && (writing || busy || !$('modal').classList.contains('hidden')); t++) await sleepMs(50); $('engToggle').disabled = false;
    fsm.t.doubleMs = 450; // leitura pelo USB tem ~90 ms de atraso: janela maior para o duplo toque
    fsm.mode = MODES.MODIFICADO; renderMode();
    try { await withProgress('Ativando o modo Modificado', 5, async (say) => { busy++; try { say('modo PRESET'); await link.setLive('mode', 1); const o = getOriginal(); say('carregando a página 1 (só RAM)'); await ramBank(buildBankForPage(store.get(profileId), 1, o.bank), 1); } finally { busy--; } }, 'Modificado ativo: use os pedais'); }
    catch (e) { log('block', 'Não foi possível ativar: ' + e.message); return; }
    engineOn = true; engineLoop();
  } else {
    engineOn = false; await sleepMs(150); fsm.t.doubleMs = +$('tDbl').value || 280;
    if (getOriginal() && pedalReady()) await restoreOriginal();
  }
  $('engToggle').textContent = 'Controle pelos pedais: ' + (engineOn ? 'LIGADO' : 'desligado'); $('engToggle').classList.toggle('on', engineOn);
}
$('engToggle').onclick = () => setEngine(!engineOn);
async function syncPedalToMode(force = false) {
  if (!lastRead) return;
  if (fsm.mode === MODES.MODIFICADO) { if (loadedPage !== pageOfSlot(selSlot)) await loadPage(pageOfSlot(selSlot)); }
  else if (loadedPage || force) { if (loadedPage) await restoreOriginal(); }
}
function setMode(m) { if (fsm.mode === m) return; if (m === MODES.ORIGINAL && engineOn) setEngine(false); fsm.mode = m; log('info', 'modo ' + m); renderMode(); return syncPedalToMode(); }
$('btnLoadPage').onclick = () => loadPage(pageOfSlot(selSlot));

// ---------- MIDI ----------
function refreshGate() {
  const id = link.identity();
  const reasons = [];
  if ($('readOnly').checked) reasons.push('modo somente leitura');
  if (!id.ok) reasons.push(...id.reasons);
  if (!link.backupComplete) reasons.push('gravação do banco exige backup completo salvo');
  reasons.push('firmware e demais escritas sempre bloqueados');
  $('gate').textContent = 'Restrições: ' + reasons.join(' · ');
  $('connBadge').textContent = lastRead ? 'pedaleira lida' : link.input || link.output ? 'porta selecionada' : 'desconectada';
  $('connBadge').className = 'pill ' + (link.input ? 'on' : 'off');
}
$('readOnly').onchange = () => { link.readOnly = $('readOnly').checked; refreshGate(); };
$('rev').oninput = () => { link.boardRevision = $('rev').value.trim(); refreshGate(); };
$('btnConnect').onclick = async () => {
  try {
    const ports = await link.init();
    $('ports').innerHTML = ports.length ? ports.map((p) => `<div>${p.dir === 'in' ? '↓' : '↑'} ${p.name} <span class="muted">(${p.manuf || '?'}) — ${p.kind}</span></div>`).join('') : 'Nenhuma porta MIDI. Ligue a chave POWER, use a Micro-USB principal e um cabo com dados.';
    for (const [sel, dir] of [['selIn', 'in'], ['selOut', 'out']]) $(sel).innerHTML = ports.filter((p) => p.dir === dir).map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
    const guess = ports.find((p) => p.dir === 'in' && /SINCO|cube/i.test(p.name));
    if (guess) { $('selIn').value = guess.id; link.listen(guess.id); link.signatureSeen = /SINCO[-\s]?CubeBaby/i.test(guess.name); log('info', 'porta candidata: ' + guess.name); }
    const og = ports.find((p) => p.dir === 'out' && /SINCO|cube/i.test(p.name)); if (og) { $('selOut').value = og.id; link.selectOutput(og.id); }
    // Windows mostra a porta so como "USB-Midi": liga a primeira entrada/saida listada (a leitura pede confirmacao)
    if (!guess && $('selIn').value) { link.listen($('selIn').value); log('info', 'entrada ligada: ' + $('selIn').selectedOptions[0].text); }
    if (!og && $('selOut').value) { link.selectOutput($('selOut').value); log('info', 'saída ligada: ' + $('selOut').selectedOptions[0].text); }
  } catch (e) { log('block', e.message); }
  refreshGate();
};
$('selIn').onchange = () => { link.listen($('selIn').value); refreshGate(); };
$('selOut').onchange = () => link.selectOutput($('selOut').value);
let lastRead = null;
$('btnRead').disabled = false; $('btnRead').title = 'Somente leitura (nameVersion + readMemory)';
$('btnRead').onclick = async () => {
  if (!link.input || !link.output) return log('block', 'Selecione entrada e saída (Detectar portas MIDI).');
  const manual = !link.portMatches();
  if (manual && !confirm('A porta não tem o nome SINCO-CubeBaby. Confirma que é a Cube Baby (porta PC)? Serão enviados apenas comandos de LEITURA.')) return;
  try {
    lastRead = await withProgress('Lendo a pedaleira', 25, (say) => link.readAll(manual, (s) => { log('info', 'lido: ' + s); say('lendo ' + s); }), 'Pedaleira lida com sucesso');
    const bank = decodePresetBank(lastRead.bank);
    $('readOut').textContent = `Dispositivo: ${lastRead.nameVersion.name}\n` + bank.map((p) => `${p.name}: type=${p.type} gain=${p.gain} tone=${p.tone} rev=${p.reverb} fb=${p.feedback} vol=${p.volume} time=${p.time} mix=${p.mix} mod=${p.modulation} cab=${p.cabinet} secoes(ir/delay/tone)=${p.irSection}/${p.delaySection}/${p.toneSection}`).join('\n');
    syncLive(); link.backupComplete = false; bankEdit = null; detectLoaded(); renderDash(); renderBank(); refreshGate(); renderPedalState(); renderPageBar(); renderIrWrite();
    log('info', 'Leitura completa (banco 48 B lido 2x iguais + 8 IR). Nada foi gravado. Salve o backup para liberar a gravação.'); toast('Pedaleira lida', 'ok');
  } catch (e) { log('block', 'Leitura falhou: ' + e.message); }
};
$('btnSaveBackup').onclick = async () => {
  const b = await buildBackup({ presetBank48: lastRead?.bank, irSectors: lastRead?.ir || [], sysexLog: link.captured, device: { input: link.input?.name, output: link.output?.name, board: link.boardRevision }, diagnostics: { ua: navigator.userAgent, at: new Date().toISOString() } });
  if (!b.complete) log('info', 'Backup PARCIAL salvo (faltam: ' + b.missing.join(', ') + '). Não habilita escrita.');
  else { link.backupComplete = true; log('info', 'Backup completo salvo: gravação do banco liberada (desmarque Somente leitura).'); toast('Backup completo salvo', 'ok'); refreshGate(); renderBank(); }
  dl(`cubebaby-backup-${Date.now()}.json`, JSON.stringify(b, null, 2));
};

// ---------- Banco A/B/C (gravação real do banco de 48 B) ----------
let bankEdit = null; // Uint8Array(48) em edição
const FIELD_PT = { type: 'Tipo (preamp)', gain: 'Ganho', tone: 'Tom', reverb: 'Reverb', feedback: 'Feedback', volume: 'Volume', time: 'Tempo', mix: 'Mix', modulation: 'Modulação', cabinet: 'Gabinete IR', irSection: 'Seção IR', delaySection: 'Seção delay', toneSection: 'Seção tom' };
function diffBank(a, b) { const d = []; for (let i = 0; i < 48; i++) if (a[i] !== b[i]) { const k = i % 16; d.push(`${PRESET_ORDER[(i / 16) | 0]}.${PRESET_FIELDS[k] || 'byte' + k}: ${a[i]} → ${b[i]}`); } return d; }
function renderBank() {
  const base = lastRead?.bank;
  if (!base) { $('bankForm').textContent = 'Leia a pedaleira para carregar os valores.'; $('btnApply').disabled = true; $('bankReset').disabled = true; return; }
  if (!bankEdit) bankEdit = Uint8Array.from(link.lastBank || base);
  const ref = link.lastBank || base;
  $('bankForm').innerHTML = PRESET_ORDER.map((n, p) => `<fieldset><legend>Preset ${n}</legend>${PRESET_FIELDS.map((f, k) => `<label class="${bankEdit[p * 16 + k] !== ref[p * 16 + k] ? 'chg' : ''}">${FIELD_PT[f]} <input type="number" data-i="${p * 16 + k}" min="0" max="${PRESET_LIMITS[f]}" value="${bankEdit[p * 16 + k]}"> <span class="muted">0–${PRESET_LIMITS[f]}</span></label>`).join('')}</fieldset>`).join('');
  $('bankForm').querySelectorAll('input').forEach((el) => (el.onchange = () => { bankEdit[+el.dataset.i] = +el.value; renderBank(); }));
  const changed = diffBank(ref, bankEdit).length, v = validateBank(bankEdit);
  $('btnApply').disabled = !changed || !v.ok; $('bankReset').disabled = !changed;
  $('bankMsg').textContent = !v.ok ? 'Valores fora dos limites: ' + v.errors.join('; ') : changed ? `${changed} alteração(ões) pendente(s). ${link.backupComplete ? '' : 'Salve o backup para gravar. '}${$('readOnly').checked ? 'Desmarque Somente leitura para gravar.' : ''}` : '';
}
$('bankReset').onclick = () => { bankEdit = null; renderBank(); };
$('readOnly').addEventListener('change', renderBank);
function detectLoaded() {
  loadedPage = null; const bank = lastRead?.bank; if (!bank) return;
  const o = getOriginal(), prof = store.get(profileId);
  if (o && o.bank.every((v, i) => v === bank[i])) return;
  if (o) for (const pg of PAGES) { try { const b = buildBankForPage(prof, pg.page, o.bank); if (b.every((v, i) => v === bank[i])) { loadedPage = pg.page; return; } } catch { /* perfil mudou */ } }
  if (!o) saveOriginal(bank);
  else toast('O banco da pedaleira difere do original guardado. Se você o editou, grave em "Presets A/B/C" para atualizar o original.');
}
async function commitBank(next, titulo, opts = {}) {
  if (!lastRead || !link.lastBank) { log('block', 'Leia a pedaleira antes de gravar.'); return false; }
  if (!link.backupComplete) { log('block', 'Salve o backup completo antes de gravar (botão Salvar backup).'); return false; }
  if ($('readOnly').checked) { log('block', 'Desmarque "Somente leitura" para gravar.'); return false; }
  const d = diffBank(link.lastBank, next);
  if (!d.length) { log('info', 'Nada a gravar: banco igual ao da pedaleira.'); if ('page' in opts) { loadedPage = opts.page; renderPageBar(); renderPedalState(); } return true; }
  if (!opts.skipConfirm && !confirm(`${titulo}\n\nIsto GRAVA na memória permanente da pedaleira (banco A/B/C). Backup salvo: sim.\n\n${d.join('\n')}\n\nConfirmar?`)) { log('info', 'Gravação cancelada.'); return false; }
  try {
    await withProgress('Gravando na pedaleira', 4, async (say) => { say('gravando e conferindo'); await link.writeBank(next, true); }, 'Gravado e verificado');
    lastRead.bank = link.lastBank.slice(); bankEdit = null;
    if ('page' in opts) { loadedPage = opts.page; if (opts.page === null && !opts.keepOriginal) saveOriginal(next); } else { loadedPage = null; saveOriginal(next); }
    renderBank(); renderPageBar(); renderPedalState();
    $('readOut').textContent = `Dispositivo: ${lastRead.nameVersion.name}\n` + decodePresetBank(lastRead.bank).map((p) => `${p.name}: ${PRESET_FIELDS.map((f) => f + '=' + p[f]).join(' ')}`).join('\n');
    log('info', `Gravado e verificado por leitura de volta (${d.length} alteração(ões)).`); toast(titulo.startsWith('Carregar') ? 'Página carregada na pedaleira' : 'Gravado e verificado', 'ok');
    return true;
  } catch (e) { log('block', 'Gravação falhou: ' + e.message); bankEdit = null; renderBank(); return false; }
}
$('btnApply').onclick = () => commitBank(bankEdit, 'Gravar presets editados');
$('bkFile').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const b = JSON.parse(await f.text()); const v = await verifyBackup(b);
    if (!v.ok) return log('block', 'Backup inválido: ' + v.reason);
    await commitBank(bankFromBackup(b), 'Restaurar banco do backup ' + f.name);
  } catch (err) { log('block', 'Falha ao restaurar: ' + err.message); }
};

// ---------- Perfis ----------
function renderProfiles() {
  queueMicrotask(() => renderDash());
  $('selProfile').innerHTML = store.profiles.map((p) => `<option value="${p.id}" ${p.id === profileId ? 'selected' : ''}>${p.name}</option>`).join('');
  renderSlots(); renderEditor(); renderPageBar();
}
function renderSlots() {
  const p = store.get(profileId); if (!p) return;
  $('slots').innerHTML = p.slots.map((s) => `<div class="slot ${s.slot === selSlot ? 'sel' : ''} ${fsm.activeSlot === s.slot ? 'active' : ''}" data-n="${s.slot}" style="--c:${s.color}">
    <b><em>${s.slot}</em>${s.name}</b><span>${'ABC'[(s.slot - 1) % 3]} · ${gestureLabel(s.slot) || ''} · ${s.category}${s.reservedEffect && s.category !== 'reservado' ? ' · reservado' : ''}</span></div>`).join('');
  $('slots').querySelectorAll('.slot').forEach((el) => (el.onclick = () => { selSlot = +el.dataset.n; renderSlots(); renderEditor(); renderPageBar(); }));
}
const gestureLabel = (n) => { for (const g of Object.keys(GESTURE_SLOT)) for (const k of Object.keys(GESTURE_SLOT[g])) if (GESTURE_SLOT[g][k] === n) return `${g === 'single' ? 'toque' : g === 'double' ? 'duplo' : 'longo'} ${k}`; };
function renderEditor() {
  const p = store.get(profileId); if (!p) return; const s = p.slots[selSlot - 1];
  $('edTitle').textContent = `#${s.slot} · ${'ABC'[(s.slot - 1) % 3]} · ${gestureLabel(s.slot) || ''}`;
  const rows = SLOT_FIELDS.map(([k, l]) => [l, s[k]]).concat([['Volume', s.volume ?? 'do preset original']]);
  $('edForm').innerHTML = `<div style="margin-bottom:10px"><b>${s.name}</b><p class="muted">${s.description || 'Sem descrição.'}</p></div>${kv(rows)}
    <div class="row" style="margin-top:14px"><label class="fld inline" style="flex:1">Efeito da biblioteca <select id="fxPick">${lib.items.map((e) => `<option value="${e.id}" ${e.id === s.effectId ? 'selected' : ''}>${e.name}</option>`).join('')}</select></label><button id="fxApply" class="primary">Aplicar ao slot</button></div>
    <p class="muted">Aplicar copia os valores do efeito para o slot. Se você editar o efeito depois, aplique-o de novo.</p>`;
  $('fxApply').onclick = () => { const e = lib.get($('fxPick').value); if (!e) return; p.slots[selSlot - 1] = slotFromEffect(selSlot, e); store.save(); renderSlots(); renderEditor(); renderPageBar(); renderDash(); toast(`“${e.name}” aplicado ao slot ${selSlot}`, 'ok'); };
  $('edWarn').textContent = validateSlot(s).join(' | ');
}
// ---- Biblioteca de efeitos (aba Pedaleira do modo Modificado) ----
function renderFxLib() {
  $('fxList').innerHTML = lib.items.map((e) => `<button class="fxitem ${e.id === selFx ? 'sel' : ''}" data-id="${e.id}" style="border-left:3px solid ${e.color}"><b>${e.name}</b><small>${e.category}${e.fidelity != null ? ' · fidelidade ' + e.fidelity + '%' : ''}</small></button>`).join('');
  $('fxList').querySelectorAll('.fxitem').forEach((el) => (el.onclick = () => { selFx = el.dataset.id; renderFxLib(); renderFxForm(); }));
}
function renderFxForm() {
  const e = lib.get(selFx); if (!e) { $('fxForm').innerHTML = '<p class="muted">Nenhum efeito.</p>'; return; }
  $('fxTitle').textContent = e.name;
  const vol = e.volume !== null && e.volume !== undefined;
  const knob = (k, l, lo, hi, dis = false) => `<div class="knob"><div><span>${l}${k === 'mod' ? ` <i>${modKind(e[k])}</i>` : ''}</span><span>${lo}–${hi}</span></div><input type="range" data-k="${k}" min="${lo}" max="${hi}" value="${e[k] ?? 0}" ${dis ? 'disabled' : ''}><input type="number" data-k="${k}" min="${lo}" max="${hi}" value="${e[k] ?? 0}" ${dis ? 'disabled' : ''}></div>`;
  $('fxForm').innerHTML = `<label>Nome <input id="fName" value="${e.name}"></label><label>Descrição <input id="fDesc" value="${e.description || ''}"></label>
    <div class="row"><label class="fld inline">Categoria <input id="fCat" value="${e.category}"></label><label class="fld inline">Cor <input type="color" id="fCol" value="${e.color}"></label></div>
    <div class="knobs">${SLOT_FIELDS.map(([k, l, lo, hi]) => knob(k, l, lo, hi)).join('')}${knob('volume', 'Volume', 0, 127, !vol)}</div>
    <label class="switch"><input type="checkbox" id="fVolOn" ${vol ? 'checked' : ''}><span class="track"></span><span class="lbl">Definir volume (desligado = mantém o volume original do preset)</span></label>
    <label>Efeito reservado (não nativo) <select id="fRes"><option value="">— nenhum —</option>${Object.keys(NATIVE_EFFECTS).filter((k) => !NATIVE_EFFECTS[k].native).map((k) => `<option ${e.reservedEffect === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>`;
  const upd = (patch) => { lib.update(selFx, patch); renderFxLib(); $('fxTitle').textContent = lib.get(selFx).name; $('fxWarn').textContent = validateSlot(lib.get(selFx)).join(' | '); };
  $('fName').oninput = (ev) => upd({ name: ev.target.value }); $('fDesc').oninput = (ev) => upd({ description: ev.target.value });
  $('fCat').oninput = (ev) => upd({ category: ev.target.value }); $('fCol').oninput = (ev) => upd({ color: ev.target.value });
  $('fRes').onchange = (ev) => upd({ reservedEffect: ev.target.value || null });
  $('fVolOn').onchange = (ev) => { upd({ volume: ev.target.checked ? (e.volume ?? 80) : null }); renderFxForm(); };
  $('fxForm').querySelectorAll('[data-k]').forEach((el) => (el.oninput = () => { const v = Math.max(+el.min, Math.min(+el.max, +el.value || 0)); upd({ [el.dataset.k]: v }); $('fxForm').querySelectorAll(`[data-k="${el.dataset.k}"]`).forEach((x) => (x.value = v)); }));
  $('fxWarn').textContent = validateSlot(e).join(' | ');
}
function renderFxTable() {
  $('fxTable').innerHTML = `<table><tr><th>Efeito</th><th>Status</th></tr>${Object.keys(NATIVE_EFFECTS).map((k) => { const st = effectStatus(k); return `<tr><td>${k}</td><td class="${st.native ? '' : 'na'}">${st.label}</td></tr>`; }).join('')}</table><p class="muted">Alternativas para efeitos não nativos: ${ALTERNATIVES.join('; ')}.</p>`;
}
$('fxNew').onclick = () => { selFx = lib.add({ name: 'Novo efeito' }).id; renderFxLib(); renderFxForm(); };
$('fxDup').onclick = () => { if (selFx) { selFx = lib.duplicate(selFx).id; renderFxLib(); renderFxForm(); } };
$('fxDel').onclick = () => { if (lib.items.length > 1 && confirm('Excluir este efeito da biblioteca? (slots que já o usam não mudam)')) { lib.remove(selFx); selFx = lib.items[0].id; renderFxLib(); renderFxForm(); } };
$('fxExp').onclick = () => dl('cubebaby-efeitos.json', lib.exportJson());
$('fxImp').onchange = async (e) => { try { lib.importJson(await e.target.files[0].text()); renderFxLib(); toast('Efeitos importados', 'ok'); } catch (err) { log('block', err.message); } };
$('btnSaveSlots').onclick = () => { store.save(); toast('Slots salvos neste navegador', 'ok'); };
$('selProfile').onchange = (e) => { profileId = e.target.value; detectLoaded(); renderProfiles(); renderPageBar(); renderPedalState(); };
$('pNew').onclick = () => { const n = prompt('Nome do perfil'); if (n) { profileId = store.create(n).id; renderProfiles(); } };
$('pDup').onclick = () => { profileId = store.duplicate(profileId).id; renderProfiles(); };
$('pRen').onclick = () => { const n = prompt('Novo nome', store.get(profileId).name); if (n) { store.rename(profileId, n); renderProfiles(); } };
$('pUp').onclick = () => { store.move(profileId, -1); renderProfiles(); }; $('pDown').onclick = () => { store.move(profileId, 1); renderProfiles(); };
$('pDel').onclick = () => { if (store.profiles.length > 1 && confirm('Excluir perfil local?')) { store.remove(profileId); profileId = store.profiles[0].id; renderProfiles(); } };
$('pApprox').onclick = () => { profileId = store.createApprox().id; renderProfiles(); log('info', 'Perfil de aproximações criado (efeitos não nativos têm fidelidade baixa; veja a descrição de cada slot).'); toast('Perfil de aproximações criado', 'ok'); };
$('pExp').onclick = () => dl('cubebaby-perfis.json', store.exportJson());
$('pImp').onchange = async (e) => { try { store.importJson(await e.target.files[0].text()); renderProfiles(); } catch (err) { log('block', err.message); } };

// ---------- IR ----------
$('irFile').onchange = async (e) => {
  try {
    const wav = parseWav(new Uint8Array(await e.target.files[0].arrayBuffer())); const v = validateIr(wav);
    $('irReport').textContent = `${wav.rate} Hz, ${wav.bits} bits, ${wav.channels} canal(is), ${wav.frames} amostras\n` + v.errors.map((x) => 'ERRO: ' + x).join('\n') + '\n' + v.warnings.join('\n');
    lastIr = v.ok ? convertIr(wav, { micDistance: +$('irMic').value }) : null; $('irDl').disabled = !lastIr;
  } catch (err) { $('irReport').textContent = 'ERRO: ' + err.message; }
};
$('irDl').onclick = () => lastIr && dl('ir-slot.bin', lastIr, 'application/octet-stream');
$('irSlot').innerHTML = Array.from({ length: 8 }, (_, i) => `<option value="${i + 1}" ${i === 7 ? 'selected' : ''}>Cab ${i + 1}${i === 7 ? ' (padrão de teste)' : ''}</option>`).join('');
function renderIrWrite() {
  const ok = !!lastRead && link.lastIr; $('irWrite').disabled = !(ok && lastIr && $('irAck').checked); $('irRestore').disabled = !(ok && $('irAck').checked);
  $('irMsg').textContent = !lastRead ? 'Leia a pedaleira primeiro.' : !lastIr ? 'Escolha e converta um WAV acima.' : !$('irAck').checked ? 'Marque o aviso para liberar.' : '';
}
['irAck', 'irSlot'].forEach((i) => $(i).addEventListener('change', renderIrWrite)); $('irFile').addEventListener('change', () => setTimeout(renderIrWrite, 300));
async function irCommit(sector, titulo) {
  if (!link.backupComplete) return log('block', 'Salve o backup completo antes (botão Salvar backup, aba Pedaleira).');
  if ($('readOnly').checked) return log('block', 'Desmarque "Somente leitura" para gravar.');
  const slot = +$('irSlot').value - 1;
  if (!confirm(`${titulo} no slot Cab ${slot + 1}?

O setor de ROM do IR será APAGADO e regravado. Backup salvo: sim. Se a leitura de volta divergir, o IR anterior é restaurado.

Confirmar?`)) return log('info', 'Gravação de IR cancelada.');
  $('irWrite').disabled = $('irRestore').disabled = true;
  try { await withProgress('Gravando o IR (ROM)', 15, async (say) => { say('apagando e gravando o setor'); await link.writeIrRom(slot, sector, true); }, 'IR gravado e verificado'); log('info', `IR gravado e verificado por leitura de volta no slot Cab ${slot + 1}.`); toast(`IR gravado no Cab ${slot + 1}`, 'ok'); }
  catch (e) { log('block', 'Gravação de IR falhou: ' + e.message); }
  renderIrWrite();
}
$('irWrite').onclick = () => lastIr && irCommit(lastIr, 'Gravar o IR convertido');
$('irRestore').onclick = () => { const slot = +$('irSlot').value - 1; if (!link.readIr?.[slot]) return log('block', 'Sem IR original lido para este slot.'); irCommit(link.readIr[slot], 'Restaurar o IR ORIGINAL (da leitura)'); };

// ---------- util ----------
function dl(name, data, type = 'application/json') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click(); }
$('logClear').onclick = () => { $('log').innerHTML = ''; logLines.length = 0; };
$('logExp').onclick = () => dl('cubebaby-log.txt', logLines.join('\n'), 'text/plain');

// ---------- Medidor de nivel (audio USB) ----------
const meter = new LevelMeter(({ rmsDb, peakDb }) => {
  const pct = (d) => Math.max(0, Math.min(100, ((Number.isFinite(d) ? d : -60) + 60) / 60 * 100));
  $('mBar').style.width = pct(rmsDb) + '%'; $('mPeak').style.left = pct(peakDb) + '%'; $('mText').textContent = `média ${fmtDb(rmsDb)} · pico ${fmtDb(peakDb)}`;
});
const meterLog = []; // {slot,name,rmsDb,peakDb}
function renderMeterTable() {
  const p = store.get(profileId); if (!p) return;
  $('mTable').innerHTML = meterLog.length ? meterLog.map((m) => `<div class="mrow"><em>${m.slot}</em><span>${m.name}</span><span>${fmtDb(m.rmsDb)}</span><span>${fmtDb(m.peakDb)}</span><div class="mb"><i style="width:${Math.max(0, Math.min(100, (m.rmsDb + 60) / 60 * 100))}%"></i></div></div>`).join('') : '<p class="muted">Nenhuma medição ainda.</p>';
}
$('mStart').onclick = async () => {
  try {
    if (meter.running) { meter.stop(); $('mStart').textContent = 'Ligar medidor'; $('mMeasure').disabled = true; $('mText').textContent = 'desligado'; return; }
    if (!$('mDev').options.length) { const d = await meter.devices(); $('mDev').innerHTML = d.map((x) => `<option value="${x.deviceId}">${x.label || 'entrada'}</option>`).join(''); const g = d.find((x) => /usb/i.test(x.label)); if (g) $('mDev').value = g.deviceId; }
    await meter.start($('mDev').value); $('mStart').textContent = 'Desligar medidor'; $('mMeasure').disabled = false;
  } catch (e) { log('block', 'Medidor: ' + e.message); }
};
$('mMeasure').onclick = async () => {
  $('mMeasure').disabled = true; $('mText').textContent = 'medindo 5 s… toque uma nota constante';
  const r = await meter.measure(5000), s = store.get(profileId).slots[selSlot - 1];
  const i = meterLog.findIndex((m) => m.slot === s.slot); const row = { slot: s.slot, name: s.name, rmsDb: r.rmsDb, peakDb: r.peakDb };
  if (i >= 0) meterLog[i] = row; else meterLog.push(row);
  store.updateSlot(profileId, selSlot, { measure: { rmsDb: r.rmsDb, peakDb: r.peakDb, at: r.at } });
  renderMeterTable(); $('mMeasure').disabled = false; log('info', `Medido slot ${s.slot}: média ${fmtDb(r.rmsDb)}, pico ${fmtDb(r.peakDb)}`);
};
renderMeterTable();

// ---------- Pop-up generico ----------
let modalClose = null;
let modalLocked = false;
function openModal({ title, body, actions = [], cls = '', onClose, locked = false }) {
  modalLocked = locked; $('modalX').style.display = locked ? 'none' : '';
  $('modalTitle').textContent = title; $('modalBody').innerHTML = body; modalClose = onClose || null; $('modalCard').className = 'modal-card ' + cls;
  $('modalActions').innerHTML = '';
  for (const a of actions) { const b = document.createElement('button'); b.textContent = a.label; if (a.primary) b.className = 'primary'; b.onclick = async () => { const keep = a.onClick ? await a.onClick() : false; if (keep !== true) closeModal(); }; $('modalActions').appendChild(b); }
  $('modal').classList.remove('hidden');
}
function closeModal() { if ($('modal').classList.contains('hidden')) return; modalLocked = false; $('modal').classList.add('hidden'); const f = modalClose; modalClose = null; if (f) f(); }
// Popup de progresso: barra + tempo estimado; ao concluir mostra o resultado e fecha sozinho.
async function withProgress(title, estSec, fn, okMsg = 'Concluído') {
  let txt = 'Iniciando…'; const t0 = Date.now(); busy++;
  openModal({ title, body: `<div class="prog"><div class="bar"><i id="pgBar"></i></div><p id="pgTxt" class="muted"></p></div>`, actions: [] });
  const tick = setInterval(() => { const el = (Date.now() - t0) / 1000, left = Math.max(0, Math.ceil(estSec - el)); const b = $('pgBar'), t = $('pgTxt'); if (b) b.style.width = Math.min(95, (el / estSec) * 100) + '%'; if (t) t.textContent = `${txt} · aguarde ~${left}s`; }, 250);
  try {
    const r = await fn((s) => { txt = s; });
    clearInterval(tick); if ($('pgBar')) $('pgBar').style.width = '100%'; if ($('pgTxt')) { $('pgTxt').className = 'done'; $('pgTxt').textContent = '✔ ' + okMsg; }
    busy--; await new Promise((res) => setTimeout(res, 900)); closeModal(); return r;
  } catch (e) {
    busy--; clearInterval(tick); if ($('pgTxt')) { $('pgTxt').className = 'fail'; $('pgTxt').textContent = '✖ ' + e.message; } $('modalActions').innerHTML = '<button class="primary">Fechar</button>'; $('modalActions').firstChild.onclick = closeModal; throw e;
  }
}
$('modalX').onclick = closeModal; document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modalLocked) closeModal(); });

// ---------- Afinador (pop-up que bloqueia a tela; usa o audio USB da pedaleira) ----------
const GAUGE_PT = (deg, r) => { const a = ((deg - 90) * Math.PI) / 180; return [(150 + r * Math.cos(a)).toFixed(1), (150 + r * Math.sin(a)).toFixed(1)]; };
function gaugeSvg() {
  let ticks = ''; for (let c = -50; c <= 50; c += 10) { const d = c * 1.1, [x1, y1] = GAUGE_PT(d, 116), [x2, y2] = GAUGE_PT(d, c === 0 ? 92 : 102); ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c === 0 ? '#4ade80' : '#566070'}" stroke-width="${c === 0 ? 3 : 2}" stroke-linecap="round"/>`; }
  const [a1, a2] = [GAUGE_PT(-55, 124), GAUGE_PT(55, 124)], [z1, z2] = [GAUGE_PT(-5.5, 124), GAUGE_PT(5.5, 124)];
  return `<svg class="gauge" id="tnGauge" viewBox="0 0 300 170"><path d="M${a1} A124 124 0 0 1 ${a2}" fill="none" stroke="#242a33" stroke-width="10" stroke-linecap="round"/><path class="zone" d="M${z1} A124 124 0 0 1 ${z2}" fill="none" stroke-width="10"/>${ticks}
    <text x="34" y="66" fill="#7e8896" font-size="20">♭</text><text x="258" y="66" fill="#7e8896" font-size="20">♯</text>
    <g class="needle" id="tnNeedle"><line x1="150" y1="150" x2="150" y2="48" stroke="#e8ebef" stroke-width="3" stroke-linecap="round"/></g><circle cx="150" cy="150" r="9" fill="#1b1e25" stroke="#e8ebef" stroke-width="2"/></svg>`;
}
let pitch = null;
let tunerFromPedal = false;
async function openTuner(fromPedal = false) {
  if (fromPedal !== true) fromPedal = false;
  if (!$('modal').classList.contains('hidden')) closeModal();
  if (!fromPedal && link.input && link.output && link.signatureSeen) {
    try { busy++; const st = await link.readLive(true); prevMode = st.mode & 1; live = await link.setLive('mode', 0x80 | prevMode); markLive(); log('info', 'Afinador da pedaleira acionado.'); } catch (e) { log('block', 'Afinador da pedaleira: ' + e.message); } finally { busy--; }
  } else if (fromPedal) prevMode = (live?.mode ?? 1) & 1;
  fsm.tunerActive = true;
  openModal({ title: 'Afinador', cls: 'tuner-modal', onClose: stopTuner, actions: [{ label: 'Fechar afinador', primary: true }],
    body: `${gaugeSvg()}<div class="tn-lamps"><div class="tn-lamp" id="tnMinus"><i>−</i>soltar</div><div class="tn-note" id="tnNoteBox"><b id="tnNote">—</b><small id="tnInfo">toque uma corda</small></div><div class="tn-lamp" id="tnPlus"><i>+</i>apertar</div></div>
    <label class="fld" style="margin-top:14px">Entrada de áudio <select id="tnDev"></select></label><p class="muted">Afinador do site: ouve o áudio USB da pedaleira. A pedaleira entra em modo afinador (saída calada) enquanto este pop-up estiver aberto.</p>` });
  pitch = new PitchListener((n) => {
    const g = $('tnGauge'); if (!g) return;
    if (!n) { $('tnNote').textContent = '—'; $('tnInfo').textContent = 'toque uma corda'; g.classList.remove('ok'); $('tnNoteBox').classList.remove('ok'); $('tnNeedle').style.transform = 'rotate(0deg)'; $('tnMinus').classList.remove('on'); $('tnPlus').classList.remove('on'); return; }
    const ok = Math.abs(n.cents) <= 5;
    $('tnNote').textContent = n.name + n.octave; $('tnInfo').textContent = `${n.freq.toFixed(1)} Hz · ${n.cents > 0 ? '+' : ''}${n.cents} cents`;
    g.classList.toggle('ok', ok); $('tnNoteBox').classList.toggle('ok', ok); $('tnNeedle').style.transform = `rotate(${Math.max(-50, Math.min(50, n.cents)) * 1.1}deg)`;
    $('tnMinus').classList.toggle('on', n.cents > 5); $('tnPlus').classList.toggle('on', n.cents < -5);
  });
  try {
    const d = await pitch.devices(); $('tnDev').innerHTML = d.map((x) => `<option value="${x.deviceId}">${x.label || 'entrada'}</option>`).join('');
    const g = d.find((x) => /usb/i.test(x.label)); if (g) $('tnDev').value = g.deviceId;
    $('tnDev').onchange = () => pitch?.start($('tnDev').value).catch((e) => ($('tnInfo').textContent = e.message));
    await pitch.start($('tnDev').value);
  } catch (e) { if ($('tnInfo')) $('tnInfo').textContent = 'Sem acesso ao áudio: ' + e.message; }
}
function stopTuner() {
  pitch?.stop(); pitch = null; fsm.tunerActive = false;
  const fromP = tunerFromPedal; tunerFromPedal = false;
  if (!fromP && link.input && link.output && link.signatureSeen && live && (live.mode & 0x80)) { busy++; link.setLive('mode', prevMode).then((st) => { live = st; markLive(); log('info', 'Afinador da pedaleira encerrado.'); }).catch((e) => log('block', 'Sair do afinador: ' + e.message)).finally(() => busy--); }
}
$('dTuner').onclick = openTuner; $('dTunerM').onclick = openTuner;

// ---------- Slot direto pelo dashboard ----------
async function activateSlot(n) {
  if (fsm.tapMode) { fsm.tapMode = false; tapper.reset(); }
  const o = getOriginal(); if (!pedalReady()) return; if (!o) return toast('Leia a pedaleira antes (Configuração › Conexão).', 'bad');
  const page = pageOfSlot(n), idx = (n - 1) % 3;
  for (let t = 0; t < 200 && (writing || busy || !$('modal').classList.contains('hidden')); t++) await sleepMs(50); // espera operacao em andamento
  try {
    await withProgress('Slot ' + n, 2, async (say) => {
      say('enviando à pedaleira'); busy++;
      try {
        if (!live || live.mode !== 1) live = await link.setLive('mode', 1);
        if (loadedPage !== page) { await link.setRamBank(buildBankForPage(store.get(profileId), page, o.bank)); loadedPage = page; }
        if (live.preset === idx) await link.setLive('preset', 0xff);
        try { live = await link.setLive('preset', idx); } catch { await sleepMs(200); live = await link.setLive('preset', idx); } // 1 nova tentativa
      } finally { busy--; }
    }, store.get(profileId).slots[n - 1].name + ' ativo');
    fsm.activeSlot = n; selSlot = n; markLive(); renderDash(); renderPageBar(); log('info', `Slot ${n} ativo pelo dashboard.`);
  } catch (e) { log('block', 'Falha ao ativar o slot: ' + e.message); }
}
// Tap tempo ao vivo: muda so o TIME do delay do efeito atual, aplica na pedaleira e salva no slot.
let tapTimer = null;
function tapTick() { renderTap(tapper.tap(performance.now())); clearTimeout(tapTimer); tapTimer = setTimeout(applyTap, 1100); }
async function applyTap() {
  const r = tapper.result(), n = fsm.activeSlot, o = getOriginal(); if (!r || !n || !o) return;
  const step = delayStepFromMs(r.ms); store.updateSlot(profileId, n, { delayTime: step });
  if (!link.input || !link.output) return;
  busy++;
  try {
    const page = pageOfSlot(n), idx = (n - 1) % 3;
    await link.setRamBank(buildBankForPage(store.get(profileId), page, o.bank)); loadedPage = page;
    await link.setLive('preset', 0xff); live = await link.setLive('preset', idx); markLive();
    log('info', `Tap: delay do slot ${n} = passo ${step} (${Math.round(msFromDelayStep(step))} ms), aplicado e salvo.`); toast(`Delay ${Math.round(msFromDelayStep(step))} ms salvo no slot ${n}`, 'ok');
  } catch (e) { log('block', 'Tap: falha ao aplicar: ' + e.message); } finally { busy--; }
}
// ---------- Tap tempo ----------
function renderTap(r) {
  $('tapOut').innerHTML = r ? `<b>${r.bpm} BPM</b> · ${r.ms} ms · delay ${Math.round(msFromDelayStep(delayStepFromMs(r.ms)))} ms (passo ${delayStepFromMs(r.ms)} de 31)` : 'Toque no TAP pelo menos 2 vezes.';
}
$('tapBtn').onclick = () => renderTap(tapper.tap(performance.now()));

// ---------- Dashboard: acesso rapido ----------
const PRESET_LABELS = [['type', 'Tipo (amp)'], ['gain', 'Ganho'], ['tone', 'Tom'], ['reverb', 'Reverb'], ['feedback', 'Feedback do delay'], ['volume', 'Volume'], ['time', 'Tempo do delay'], ['mix', 'Mix do delay'], ['modulation', 'Modulação'], ['cabinet', 'Cabinet (IR)']];
const kv = (rows) => `<div class="kv">${rows.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;
let liveKind = 'live', live = null, busy = 0, prevMode = 1, lastPreset = 0;
const pedalReady = () => { if (!link.input || !link.output) { toast('Conecte a pedaleira (Configuração › Conexão).', 'bad'); return false; } return true; };
function markLive() { if (live && live.preset <= 2) lastPreset = live.preset; const md = live ? live.mode & 1 : -1; document.querySelectorAll('#dPresets .stomp').forEach((b) => b.classList.toggle('on', !!live && md === 1 && +b.dataset.i === live.preset)); $('dEdit').classList.toggle('on', md === 0 && liveKind === 'edit'); $('dLive').classList.toggle('on', md === 0 && liveKind === 'live'); $('dTuner').classList.toggle('on', !!live && (live.mode & 0x80) !== 0); }
async function syncLive() { try { if (link.input && link.output) { live = await link.readLive(); markLive(); } } catch { /* sem pedaleira */ } }
// Acompanha a pedaleira: footswitches fisicos mudam o preset/modo e o site reflete sozinho.
setInterval(async () => {
  if (engineOn || busy || link.waiter || !link.signatureSeen || !link.input || !link.output || document.hidden) return;
  busy++;
  try {
    const st = await link.readLive(true); const was = live; live = st; markLive();
    const tun = (st.mode & 0x80) !== 0, wasTun = !!was && (was.mode & 0x80) !== 0;
    if (tun && !wasTun && !fsm.tunerActive) openTuner(true);
    if (!tun && wasTun && fsm.tunerActive) { tunerFromPedal = true; closeModal(); }
  } catch { /* ignora falha momentanea */ } finally { busy--; }
}, 1500);
const NO_CMD = '<p class="muted">O site ainda <b>não consegue acionar</b> isso na pedaleira: não existe comando conhecido (troca de programa MIDI foi testada e a pedaleira ignorou). Próximo passo: capturar o que o CubeSuite oficial envia.</p>';
function renderDash() {
  const presets = lastRead ? decodePresetBank(lastRead.bank) : null;
  $('dPresets').innerHTML = ['A', 'B', 'C'].map((l, i) => `<button class="stomp" data-i="${i}"><i></i><b>${l}</b><small>${presets ? 'amp ' + presets[i].type : 'preset'}</small></button>`).join('');
  $('dNote').textContent = presets ? '' : 'Leia a pedaleira (Configuração › Conexão) para ver os valores de cada preset.';
  $('dPresets').querySelectorAll('.stomp').forEach((b) => (b.onclick = async () => {
    const i = +b.dataset.i;
    if (!pedalReady()) return;
    const off = live && live.mode === 1 && live.preset === i; // tocar no ativo = nenhum preset (como na pedaleira)
    try { const st = await withProgress(off ? 'Nenhum preset' : 'Preset ' + 'ABC'[i], 2, async (say) => { say('enviando à pedaleira'); busy++; try { return await link.setLive('preset', off ? 0xff : i); } finally { busy--; } }, off ? 'Nenhum preset selecionado' : 'Pedaleira no preset ' + 'ABC'[i]); live = st; markLive(); log('info', off ? 'Nenhum preset (tudo desligado) confirmado.' : 'Preset ' + 'ABC'[i] + ' acionado na pedaleira e confirmado por leitura.'); }
    catch (e) { log('block', 'Falha ao trocar preset: ' + e.message); }
  }));
  markLive();
  const prof = store.get(profileId);
  // Modificado: um botao estilo pedal por efeito, agrupado por footswitch (descricao em cima). Clicou = toca na pedaleira.
  const COLS = [['A', [[1, 'Toque'], [4, 'Duplo'], [7, 'Longo']]], ['B', [[2, 'Toque'], [5, 'Duplo'], [8, 'Longo']]], ['C', [[3, 'Toque'], [6, 'Duplo'], [0, 'Longo']]]];
  $('dSlots').innerHTML = !prof ? '' : COLS.map(([k, items]) => `<div class="fscol"><h4>${k}</h4>${items.map(([n, g]) => n
    ? `<div class="stompcell"><small class="lbl">${g} ${k}</small><button class="stomp slotst ${fsm.activeSlot === n ? 'on' : ''}" data-n="${n}" style="--c:${prof.slots[n - 1].color}"><i></i><b>${n}</b></button><span class="desc">${prof.slots[n - 1].name}</span></div>`
    : `<div class="stompcell"><small class="lbl">${g} ${k}</small><button class="stomp tap ${fsm.tapMode ? 'on' : ''}" id="dTapC"><i></i><b>TAP</b></button><span class="desc">${fsm.tapMode ? 'tap ligado: marque em C, A ou B sai' : 'tap tempo do delay'}</span></div>`).join('')}</div>`).join('');
  $('dSlots').querySelectorAll('button.slotst').forEach((b) => (b.onclick = () => activateSlot(+b.dataset.n)));
  const tc = $('dTapC'); if (tc) tc.onclick = () => { if (fsm.tapMode) { tapTick(); } else { fsm.tapMode = true; tapper.reset(); toast('Tap tempo LIGADO: clique em TAP no ritmo (ou toque C). A ou B sai.', 'ok'); renderDash(); } };
}
// Edit / Live preset: a pedaleira muda de modo por conta propria; o dashboard so orienta e, no Edit, le e guarda uma copia.
async function saveEditedBank() {
  if (!link.input || !link.output || !lastRead) { toast('Conecte e leia a pedaleira primeiro (aba Conexão).', 'bad'); return; }
  try {
    const cur = await link.readMem(5, 0, 48, true), prev = lastRead.bank; let diff = 0; cur.forEach((b, i) => { if (b !== prev[i]) diff++; });
    const snaps = JSON.parse(localStorage.getItem('cubebaby.snapshots.v1') || '[]'); snaps.push({ at: new Date().toISOString(), bank48: btoa(String.fromCharCode(...cur)) });
    localStorage.setItem('cubebaby.snapshots.v1', JSON.stringify(snaps.slice(-20)));
    lastRead.bank = Uint8Array.from(cur); link.lastBank = Uint8Array.from(cur); bankEdit = null; renderBank(); renderDash();
    log('info', `Banco relido após edição na pedaleira (${diff} bytes diferentes) e guardado como cópia local.`); toast(diff ? `Edição salva: ${diff} bytes mudaram` : 'Lido: nada mudou desde a última leitura', 'ok');
  } catch (e) { log('block', 'Não foi possível ler: ' + e.message); }
}
function openEditModal() {
  openModal({ title: 'Modo EDIT PRESET', locked: true, body: '<p>✔ A pedaleira está em <b>EDIT</b>: o som do preset ativo foi copiado e os knobs passam a valer.</p><p class="muted">Ajuste na pedaleira. <b>Guardar</b> salva o som atual no slot escolhido (como segurar o footswitch). <b>Sair</b> volta ao modo LIVE PRESET (A/B/C).</p><label class="fld">Guardar no slot <select id="edSlot"><option value="0">1 — A</option><option value="1">2 — B</option><option value="2">3 — C</option></select></label>',
    actions: [{ label: 'Sair', onClick: async () => { try { live = await link.setLive('mode', 1); markLive(); } catch (e) { log('block', e.message); } } }, { label: 'Guardar no slot', primary: true, onClick: async () => { const s = +$('edSlot').value; await storeToSlot(s); openEditModal(); return true; } }] });
}
async function storeToSlot(s) {
  if (!lastRead || !link.lastBank) return toast('Leia a pedaleira primeiro (Configuração › Conexão).', 'bad');
  try {
    busy++; const cur = await link.readApplied();
    const next = Uint8Array.from(link.lastBank); cur.forEach((v, k) => (next[s * 16 + k] = v));
    await commitBank(next, `Guardar o som atual no slot ${s + 1} (${'ABC'[s]})`);
  } catch (e) { log('block', 'Falha ao guardar: ' + e.message); } finally { busy--; }
}
$('dEdit').onclick = async () => { if (!pedalReady()) return; liveKind = 'edit'; if (await enterEditNow()) openEditModal(); };
async function enterEditNow() { try { const p = live?.preset ?? 0; live = await withProgress('Entrando em EDIT', 3, async (say) => { say('copiando preset ' + 'ABC'[p]); busy++; try { return await link.enterEdit(p); } finally { busy--; } }, 'Pedaleira em modo EDIT'); markLive(); return true; } catch (e) { log('block', 'Falha ao entrar em EDIT: ' + e.message); return false; } }
function openLiveModal() {
  openModal({ title: 'Modo LIVE PRESET', locked: true, body: '<p>✔ A pedaleira está em <b>LIVE</b>: os knobs mandam no som e os footswitches ligam/desligam as seções (reverb+cab, delay+mod, amp).</p><p class="muted"><b>Guardar</b> salva o som atual no slot escolhido (como segurar o footswitch). <b>Sair</b> volta ao modo PRESET (A/B/C).</p><label class="fld">Guardar no slot <select id="edSlot"><option value="0">1 — A</option><option value="1">2 — B</option><option value="2">3 — C</option></select></label>',
    actions: [{ label: 'Sair', onClick: async () => { try { live = await withProgress('Saindo do LIVE', 2, async (say) => { say('voltando ao modo PRESET'); busy++; try { let st = await link.setLive('mode', 1); if (st.preset > 2) st = await link.setLive('preset', lastPreset); return st; } finally { busy--; } }, 'Pedaleira no modo PRESET'); markLive(); } catch (e) { log('block', 'Falha: ' + e.message); } return true; } },
      { label: 'Guardar no slot', primary: true, onClick: async () => { const s = +$('edSlot').value; await storeToSlot(s); openLiveModal(); return true; } }] });
}
$('dLive').onclick = async () => { if (!pedalReady()) return; liveKind = 'live'; try { live = await withProgress('Entrando em LIVE', 2, async (say) => { say('enviando à pedaleira'); busy++; try { return await link.setLive('mode', 0); } finally { busy--; } }, 'Pedaleira em modo LIVE'); markLive(); openLiveModal(); } catch (e) { log('block', 'Falha: ' + e.message); } };

$('selOut').addEventListener('change', () => setTimeout(syncLive, 400));
renderMode(); renderProfiles(); renderFxLib(); renderFxForm(); renderFxTable(); renderTap(null); refreshGate(); moveInk(); log('info', 'Dashboard iniciado em modo somente leitura.');

// ---------- Sincronizacao (MongoDB via API) ----------
function renderSync() { const c = getCfg(); $('syUrl').value = c?.url || DEFAULT_URL; $('syKey').value = c?.key || ''; $('syState').textContent = c ? `${syncStatus.state}${syncStatus.msg ? ' · ' + syncStatus.msg : ''}` : 'desligada (sem chave): os dados ficam só neste navegador'; }
$('sySave').onclick = async () => { setCfg($('syUrl').value.trim(), $('syKey').value.trim()); $('syState').textContent = 'sincronizando…'; const ch = await pullAll(() => location.reload()); if (!ch) renderSync(); };
renderSync();
