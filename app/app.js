import { MidiLink } from './midi.js';
import { FootswitchFSM, MODES, slotFor, gestureOfSlot, GESTURE_LABEL, GESTURES } from './fsm.js';
import { pullAll, getCfg, setCfg, status as syncStatus, DEFAULT_URL } from './sync.js';
import { ProfileStore, EffectLibrary, slotFromEffect } from './store.js';
import { TapTempo, delayStepFromMs, msFromDelayStep } from './tap.js';
import { LevelMeter, fmtDb } from './meter.js';
import { PitchListener } from './tuner.js';
import { newSlot, validateSlot, NATIVE_EFFECTS, effectStatus, ALTERNATIVES, modKind, SLOT_FIELDS } from './model.js';
import { buildBankForSlot, buildPersistentBank, pageOfSlot, PAGES } from './modified.js';
import { parseWav, validateIr, convertIr, parseIrSector, validateIrSector, buildIrSector } from './ir.js';
import { buildBackup, verifyBackup, bankFromBackup } from './backup.js';
import { decodePresetBank, encodePresetBank, validateBank, PRESET_FIELDS, PRESET_LIMITS, PRESET_ORDER, readMemory } from './protocol.js';

const $ = (id) => document.getElementById(id);
const logLines = [];
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg; $('toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, 3800);
}
function log(kind, msg) {
  const line = `${new Date().toISOString().slice(11, 23)} ${kind.toUpperCase().padEnd(5)} ${msg}`;
  logLines.push(line);
  const d = document.createElement('div'); d.className = kind; d.textContent = line; const L = $('log'); L.appendChild(d); while (L.childElementCount > 600) L.firstChild.remove(); L.scrollTop = 1e9;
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
  if (ev.type === 'mode') applyModeToPedal();
  if (ev.type === 'tuner') { if (loopOn) fsm.tunerActive = !!live && (live.mode & 0x80) !== 0; else (ev.active ? openTuner() : closeModal()); } // com a pedaleira, ela mesma liga o afinador
  if (ev.type === 'page') { setPage(ev.page); toast('Página ' + ev.page + (ev.page === 1 ? ' (limpos)' : ' (drive)'), 'ok'); }
  if (ev.type === 'tap') tapTick(ev.at);
  if (ev.type === 'slot' && store.get(profileId).slots[ev.slot - 1]?.empty) { toast(`${gestureLabel(ev.slot)} (página ${pageOfSlot(ev.slot)}) está vazio`, 'bad'); return; }
  if (ev.type === 'slot') { selSlot = ev.slot; renderSlots(); renderEditor(); if (link.input && link.output && lastRead) queueApply(ev.slot); else { renderDash(); renderPageBar(); } }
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
  $('mbTitle').textContent = m ? 'Modo MODIFICADO — 12 efeitos em 2 páginas' : 'Modo ORIGINAL — os 3 presets de fábrica A/B/C';
  $('mbText').textContent = m ? 'A e B: toque, duplo e longo = 6 efeitos por página · C: só tap do delay · A+B curto = página 1 (limpos) · B+C curto = página 2 (drive) · B+C longo = afinador · A+B longo = volta ao Original. Nada é gravado na flash.' : 'Aqui você mexe direto nos 3 presets reais da pedaleira, como no software oficial. Nada de slots neste modo.';
  $('mbSteps').innerHTML = (m ? ['Configuração › Conexão: detectar, ler, salvar backup', 'Configuração › Pedaleira: crie e edite efeitos', 'Configuração › Editor de slots: escolha o efeito de cada gesto'] : ['Configuração › Conexão: detectar, ler, salvar backup', 'Desligue "Somente leitura"', 'Configuração › Pedaleira: edite A/B/C · IR: gabinetes']).map((x) => `<li>${x}</li>`).join('');
  const act = document.querySelector('#tabs button.on'); if (act?.dataset.only && act.dataset.only !== fsm.mode) goTab('conn');
  if (fsm.mode !== lastShownMode) { lastShownMode = fsm.mode; playModeChange(m); }
  document.body.dataset.mode = fsm.mode;
  renderSlots(); renderPageBar(); renderPedalState(); renderDash();
}
$('modeSeg').querySelectorAll('button').forEach((b) => (b.onclick = () => setMode(b.dataset.m)));

// ---------- Modo MODIFICADO na pedaleira: o site le os pedais e manda o efeito (so RAM, nunca a flash) ----------
const ORIG_KEY = 'cubebaby.originalBank.v1';
const getOriginal = () => { try { const o = JSON.parse(localStorage.getItem(ORIG_KEY)); return o && o.bank?.length === 48 ? { bank: Uint8Array.from(o.bank), at: o.at } : null; } catch { return null; } };
const saveOriginal = (bank) => localStorage.setItem(ORIG_KEY, JSON.stringify({ bank: Array.from(bank), at: new Date().toISOString() }));
const fsTrace = (window.__fsTrace = []); let lastSig = '---';
let modActive = false, origPreset = 0, loopOn = false, suppress = false, applyQ = null, applying = false;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const slotName = (n) => store.get(profileId)?.slots[n - 1]?.name || 'efeito ' + n;
function renderPedalState() {
  const o = getOriginal();
  $('pedalState').textContent = !lastRead ? 'Pedaleira não lida: conecte e leia em Configuração › Conexão.'
    : (modActive ? `Pedaleira com o efeito ${fsm.activeSlot ? fsm.activeSlot + ' (' + slotName(fsm.activeSlot) + ')' : 'do Modificado'} — só na RAM. ` : 'Pedaleira com o banco original. ') + (o ? `Original guardado em ${o.at.slice(0, 16).replace('T', ' ')}.` : 'Sem banco original guardado.');
}
function renderPageBar() {
  const p = store.get(profileId); if (!p) return;
  $('pageBar').innerHTML = PAGES.map((pg) => `<div class="page ${pageOfSlot(selSlot) === pg.page ? 'sel' : ''} ${fsm.page === pg.page ? 'loaded' : ''}" data-p="${pg.page}"><b>Página ${pg.page} · ${pg.page === 1 ? 'A+B' : 'B+C'}</b><span>${pg.slots.map((n) => gestureLabel(n) + ': ' + p.slots[n - 1].name).join(' · ')}</span></div>`).join('');
  $('pageBar').querySelectorAll('.page').forEach((el) => (el.onclick = () => { selSlot = PAGES[+el.dataset.p - 1].slots[0]; setPage(+el.dataset.p); renderSlots(); renderEditor(); }));
}
function setPage(page) { fsm.page = page; renderPageBar(); renderDash(); }
// Efeito n nos tres presets (RAM) e confere o que a pedaleira aplicou; se nao recarregou, pula para outro preset identico.
// LED da pedaleira = pedal do efeito (efeito do A acende o A, do B acende o B).
const homeIdx = () => (fsm.activeSlot ? 'ABC'.indexOf(gestureOfSlot(fsm.activeSlot).key) : 0);
let ownUntil = 0, lastPresetSeen = null, lastPresetChange = 0;
async function pokePreset(p) { ownUntil = performance.now() + 250; await link.pokeLive('preset', p); lastPresetSeen = p; ownUntil = performance.now() + 150; }
// Efeito n nos tres presets (RAM); seleciona o preset do pedal do efeito e confere o que a pedaleira aplicou.
async function applyEffect(n) {
  const o = getOriginal(); if (!o) throw new Error('leia a pedaleira antes (o banco original é guardado na leitura)');
  const bank = buildBankForSlot(store.get(profileId), n, o.bank), target = 'ABC'.indexOf(gestureOfSlot(n).key);
  await link.pokeRamBank(bank); modActive = true;
  let st = await link.readLive(true);
  if (!(st.mode & 0x80)) {
    if (st.mode !== 1) { await link.pokeLive('mode', 1); st = { ...st, mode: 1 }; }
    const same = (ap) => ap.every((v, i) => v === bank[i]);
    const hop = async () => { await pokePreset(target === 2 ? 0 : 2); await pokePreset(target); }; // passa por outro preset identico para recarregar
    if (st.preset !== target) await pokePreset(target);
    if (!same(await link.readApplied())) { await hop(); if (!same(await link.readApplied())) throw new Error('a pedaleira não aplicou o efeito'); }
    st = { ...st, preset: target };
  }
  live = st; fsm.activeSlot = n; selSlot = n; fsm.page = pageOfSlot(n);
  markLive(); renderDash(); renderSlots(); renderEditor(); renderPageBar(); renderPedalState();
  log('info', `Efeito ${n} (${slotName(n)}) ativo na pedaleira.`);
}
function queueApply(n) { applyQ = n; if (!applying) runApply(); }
async function runApply() {
  applying = true;
  while (applyQ != null) { const n = applyQ; applyQ = null; try { await applyEffect(n); } catch (e) { log('block', 'Falha ao trocar de efeito: ' + e.message); } }
  applying = false;
}
// Loop sempre ligado com a pedaleira conectada: le os footswitches e o estado (preset/modo/afinador).
// Loop sempre ligado com a pedaleira conectada. Le os footswitches E o preset: um toque rapido pode cair entre duas leituras
// dos pedais, mas a troca de preset que o firmware faz em cada toque fica registrada; ela confirma (ou repoe) o toque perdido.
async function pedalLoop() {
  if (loopOn) return; loopOn = true; let fails = 0;
  fsm.t.doubleMs = Math.max(+$('tDbl').value || 0, 450); fsm.t.comboWindowMs = 250; // leitura pelo USB tem atraso: janelas maiores
  const pend = { A: [], B: [], C: [] }; // toques vistos pelos pedais ainda nao confirmados pelo preset
  log('info', 'Pedais: o site está lendo os footswitches.');
  while (link.input && link.output && link.signatureSeen) {
    if (busy) { await sleepMs(60); lastPresetSeen = null; continue; }
    try {
      const fs = await link.readFs(); const st = await link.readLive(true); const now = performance.now();
      const sig = (fs.A ? 'A' : '-') + (fs.B ? 'B' : '-') + (fs.C ? 'C' : '-') + ' p' + st.preset + ' m' + st.mode; if (sig !== lastSig) { lastSig = sig; fsTrace.push([Math.round(now), sig]); if (fsTrace.length > 600) fsTrace.shift(); }
      const tun = (st.mode & 0x80) !== 0;
      if (suppress) { if (!fs.A && !fs.B && !fs.C) suppress = false; }
      else if (!tun && !(live && live.mode & 0x80)) {
        for (const k of ['A', 'B', 'C']) {
          if (fs[k] && !fsm.sw[k].down) { fsm.press(k, now); pend[k].push(now); }
          else if (!fs[k] && fsm.sw[k].down) fsm.release(k, now);
          if (!fsm.sw[k].down) pend[k] = pend[k].filter((t) => now - t < 500);
        }
        const p0 = lastPresetSeen, p1 = st.preset;
        if (p0 !== null && p1 !== p0 && now > ownUntil && st.mode === 1 && fsm.mode === MODES.MODIFICADO) {
          lastPresetChange = now;
          const key = p1 <= 2 ? 'ABC'[p1] : p0 <= 2 ? 'ABC'[p0] : null;
          if (key) { if (pend[key].length) pend[key].shift(); else if (!fsm.sw[key].down) { fsm.press(key, now - 60); fsm.release(key, now - 30); fsTrace.push([Math.round(now), 'toque recuperado ' + key]); } }
        }
      }
      lastPresetSeen = st.preset;
      await followLive(st, now);
      fails = 0;
    } catch (e) { if (++fails === 6) log('block', 'Leitura dos pedais falhando: ' + e.message); await sleepMs(fails > 6 ? 800 : 80); }
    await sleepMs(2);
  }
  loopOn = false; log('info', 'Pedais: leitura parada (pedaleira desconectada).');
}
async function followLive(st, now = performance.now()) {
  const was = live; live = st; markLive();
  const tun = (st.mode & 0x80) !== 0, wasTun = !!was && (was.mode & 0x80) !== 0;
  if (tun !== wasTun) { suppress = true; fsm.swallow(); }
  if (tun && !wasTun && !fsm.tunerActive) openTuner(true);
  if (!tun && wasTun && fsm.tunerActive) { tunerFromPedal = true; closeModal(); }
  if (tun || fsm.mode !== MODES.MODIFICADO || !modActive || applying || busy || applyQ != null) return;
  // No Modificado a pedaleira fica em PRESET com o LED no pedal do efeito (A+B nativo liga o LIVE; o C e o toque no ativo mudam o preset).
  if (st.mode !== 1) { await link.pokeLive('mode', 1); live = { ...st, mode: 1 }; return; }
  const home = homeIdx(), idle = ['A', 'B', 'C'].every((k) => !fsm.sw[k].down && !fsm.sw[k].taps);
  if (st.preset > 2) { // sem preset = sem som: volta ja. Com um toque pendente, usa um preset identico de outro pedal para nao estragar o duplo.
    const pk = ['A', 'B'].find((k) => fsm.sw[k].down || fsm.sw[k].taps), p = idle || !pk ? home : pk === 'A' ? 1 : 0;
    await pokePreset(p); live = { ...st, preset: p };
  }
  else if (st.preset !== home && idle && now - lastPresetChange > 250) { await pokePreset(home); live = { ...st, preset: home }; } // ex.: C piscou; volta ao pedal do efeito
}
async function applyModeToPedal() {
  renderMode();
  if (!link.input || !link.output || !lastRead) return;
  for (let t = 0; t < 100 && busy; t++) await sleepMs(50);
  if (fsm.mode === MODES.MODIFICADO) {
    if (!getOriginal()) return toast('Leia a pedaleira antes (Configuração › Conexão).', 'bad');
    if (!modActive && live && live.preset <= 2) origPreset = live.preset;
    const n = fsm.activeSlot || slotFor(fsm.page, 'A', 'single');
    try { await withProgress('Modo Modificado', 2, async (say) => { say('carregando ' + slotName(n) + ' (só RAM)'); await applyEffect(n); }, 'Modificado ativo: use os pedais'); }
    catch (e) { log('block', 'Não foi possível ativar o Modificado: ' + e.message); }
  } else await restoreOriginal();
}
async function restoreOriginal() {
  const o = getOriginal(); if (!modActive || !o) return true;
  try {
    await withProgress('Voltando ao original', 3, async (say) => {
      say('restaurando A/B/C na RAM'); busy++;
      try { await link.setRamBank(o.bank); modActive = false; const st = await link.readLive(true); if (st.mode !== 1 && !(st.mode & 0x80)) await link.pokeLive('mode', 1); live = await link.setLive('preset', origPreset); }
      finally { busy--; }
    }, 'Pedaleira no modo ORIGINAL');
    fsm.activeSlot = null; markLive(); renderDash(); renderPedalState(); return true;
  } catch (e) { log('block', 'Falha ao restaurar: ' + e.message); return false; }
}
function setMode(m) { if (fsm.mode === m) return; fsm.mode = m; fsm.page = 1; log('info', 'modo ' + m); return applyModeToPedal(); }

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
    syncLive(); link.backupComplete = false; bankEdit = null; detectLoaded(); renderDash(); renderBank(); refreshGate(); renderPedalState(); renderPageBar(); renderIrWrite(); renderIrGrid(); renderPersist();
    log('info', 'Leitura completa (banco 48 B lido 2x iguais + 8 IR). Nada foi gravado. Salve o backup para liberar a gravação.'); toast('Pedaleira lida', 'ok');
  } catch (e) { log('block', 'Leitura falhou: ' + e.message); }
};
$('btnSaveBackup').onclick = async () => {
  const b = await buildBackup({ presetBank48: lastRead?.bank, irSectors: lastRead?.ir || [], sysexLog: link.captured, device: { input: link.input?.name, output: link.output?.name, board: link.boardRevision }, diagnostics: { ua: navigator.userAgent, at: new Date().toISOString() } });
  if (!b.complete) log('info', 'Backup PARCIAL salvo (faltam: ' + b.missing.join(', ') + '). Não habilita escrita.');
  else { link.backupComplete = true; log('info', 'Backup completo salvo: gravação do banco liberada (desmarque Somente leitura).'); toast('Backup completo salvo', 'ok'); refreshGate(); renderBank(); renderPersist(); }
  dl(`cubebaby-backup-${Date.now()}.json`, JSON.stringify(b, null, 2));
};

// Copia do firmware: le a flash (memoria 0) inteira em blocos de 128 B e baixa um .bin + SHA-256. SO LEITURA.
$('btnFwDump').onclick = async () => {
  if (!link.input || !link.output) return log('block', 'Clique em Detectar portas MIDI primeiro.');
  const manual = !link.portMatches();
  if (!confirm('Copiar o firmware da pedaleira? São só comandos de LEITURA (nada é gravado). Leva uns 3 a 5 minutos: não feche a aba nem desligue a pedaleira.')) return;
  const MAX = 0x100000, CH = 128, buf = new Uint8Array(MAX); let end = MAX;
  const readBlock = async (addr) => { for (let t = 0; t < 3; t++) { try { const r = await link.request(readMemory(0, addr, CH), manual); if (r.kind === 'memory' && r.data.length === CH && r.addr === addr) return r.data; } catch {} await new Promise((s) => setTimeout(s, 60)); } return null; };
  try {
    await withProgress('Copiando o firmware (só leitura)', 300, async (say) => {
      for (let a = 0; a < MAX; a += CH) {
        const d = await readBlock(a);
        if (!d) { if (a === 0) throw new Error('a pedaleira não respondeu à leitura da flash'); end = a; log('info', `flash: leitura parou em 0x${a.toString(16)} (fim da memória?)`); break; }
        buf.set(d, a);
        if ((a & 0x3fff) === 0) say(`lido ${(a / 1024) | 0} KiB de até ${MAX / 1024} KiB`);
      }
    }, 'Firmware copiado');
  } catch (e) { return log('block', 'Cópia do firmware falhou: ' + e.message); }
  // memoria espelhada (o endereco da a volta): se a 2a metade repete a 1a, o tamanho real e a metade
  for (let half = end / 2; half >= 0x40000 && end === half * 2; half /= 2) { if (buf.subarray(half, end).every((v, i) => v === buf[i])) { end = half; log('info', 'flash: espelho detectado, tamanho real 0x' + end.toString(16)); } else break; }
  const img = buf.slice(0, end), sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', img))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  dl(`cubebaby-firmware-${stamp}.bin`, img, 'application/octet-stream');
  dl(`cubebaby-firmware-${stamp}.sha256.txt`, `${sha}  cubebaby-firmware-${stamp}.bin\ntamanho: ${end} bytes (0x${end.toString(16)})\n`, 'text/plain');
  log('info', `Firmware copiado: ${end} bytes, SHA-256 ${sha}. Nada foi gravado.`); toast('Firmware copiado (arquivo .bin baixado)', 'ok');
};

// ---------- Banco A/B/C (gravação real do banco de 48 B) ----------
let bankEdit = null; // Uint8Array(48) em edição
const FIELD_PT = { type: 'Tipo (preamp)', gain: 'Ganho', tone: 'Tom', reverb: 'Reverb', feedback: 'Feedback', volume: 'Volume', time: 'Tempo', mix: 'Mix', modulation: 'Modulação', cabinet: 'Gabinete IR', irSection: 'Seção IR', delaySection: 'Seção delay', toneSection: 'Seção tom' };
function diffBank(a, b) { const d = []; for (let i = 0; i < 48; i++) if (a[i] !== b[i]) { const k = i % 16; d.push(`${PRESET_ORDER[(i / 16) | 0]}.${PRESET_FIELDS[k] || 'byte' + k}: ${a[i]} → ${b[i]}`); } return d; }
// Potenciometro: arraste para cima/baixo (ou roda do mouse / setas) e o valor muda na hora.
const POT_A = 135;
function potHtml(v, lo, hi, attrs) { return `<div class="pot" tabindex="0" ${attrs} data-lo="${lo}" data-hi="${hi}" title="Arraste para cima/baixo ou use a roda"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" class="pring"/><circle cx="20" cy="20" r="11" class="pbody"/><line x1="20" y1="20" x2="20" y2="10" class="pmark" style="transform:rotate(${potDeg(v, lo, hi)}deg)"/></svg></div>`; }
const potDeg = (v, lo, hi) => -POT_A + ((v - lo) / Math.max(1, hi - lo)) * 2 * POT_A;
function bindPot(el, get, set, done = () => {}) {
  const lo = +el.dataset.lo, hi = +el.dataset.hi, mark = el.querySelector('.pmark');
  const apply = (v) => { v = Math.max(lo, Math.min(hi, Math.round(v))); if (v === get()) return; set(v); mark.style.transform = `rotate(${potDeg(v, lo, hi)}deg)`; };
  el.onpointerdown = (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); const y0 = e.clientY, v0 = get(), per = 160 / Math.max(1, hi - lo);
    el.onpointermove = (m) => apply(v0 + (y0 - m.clientY) / Math.min(per, 12)); el.onpointerup = () => { el.onpointermove = null; el.onpointerup = null; done(); }; };
  el.onwheel = (e) => { e.preventDefault(); apply(get() + (e.deltaY < 0 ? 1 : -1)); clearTimeout(el._t); el._t = setTimeout(done, 350); };
  el.onkeydown = (e) => { const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); apply(get() + d); clearTimeout(el._t); el._t = setTimeout(done, 350); } };
}
function renderBank() {
  const base = lastRead?.bank;
  if (!base) { $('bankForm').textContent = 'Leia a pedaleira para carregar os valores.'; $('btnApply').disabled = true; $('bankReset').disabled = true; return; }
  if (!bankEdit) bankEdit = Uint8Array.from(link.lastBank || base);
  const ref = link.lastBank || base, pn = presetNames();
  $('bankForm').innerHTML = PRESET_ORDER.map((n, p) => `<fieldset><legend>Preset ${n}${pn[p] ? ' · ' + pn[p] : ''} <button class="ren" data-r="${p}" title="Renomear">✎ renomear</button></legend>${PRESET_FIELDS.map((f, k) => { const ix = p * 16 + k, lim = PRESET_LIMITS[f];
    return `<div class="brow ${bankEdit[ix] !== ref[ix] ? 'chg' : ''}"><span>${FIELD_PT[f]}</span><input type="number" data-i="${ix}" min="0" max="${lim}" value="${bankEdit[ix]}">${lim > 1 ? potHtml(bankEdit[ix], 0, lim, `data-pi="${ix}"`) : '<i></i>'}<small class="muted">0–${lim}</small></div>`; }).join('')}</fieldset>`).join('');
  $('bankForm').querySelectorAll('input').forEach((el) => (el.onchange = () => { bankEdit[+el.dataset.i] = Math.max(0, Math.min(+el.max, +el.value || 0)); renderBank(); }));
  $('bankForm').querySelectorAll('.pot').forEach((el) => { const ix = +el.dataset.pi, inp = $('bankForm').querySelector(`input[data-i="${ix}"]`);
    bindPot(el, () => bankEdit[ix], (v) => { bankEdit[ix] = v; inp.value = v; inp.closest('.brow').classList.toggle('chg', v !== ref[ix]); }, () => renderBank()); });
  $('bankForm').querySelectorAll('.ren').forEach((b) => (b.onclick = () => { const i = +b.dataset.r, v = prompt(`Nome do preset ${'ABC'[i]}`, pn[i] || ''); if (v === null) return; pn[i] = v.trim().slice(0, 24); localStorage.setItem(PN_KEY, JSON.stringify(pn)); renderBank(); renderDash(); }));
  const changed = diffBank(ref, bankEdit).length, v = validateBank(bankEdit);
  $('btnApply').disabled = !changed || !v.ok; $('bankReset').disabled = !changed;
  $('bankMsg').textContent = !v.ok ? 'Valores fora dos limites: ' + v.errors.join('; ') : changed ? `${changed} alteração(ões) pendente(s). ${link.backupComplete ? '' : 'Salve o backup para gravar. '}${$('readOnly').checked ? 'Desmarque Somente leitura para gravar.' : ''}` : '';
}
$('bankReset').onclick = () => { bankEdit = null; renderBank(); };
$('readOnly').addEventListener('change', renderBank);
function detectLoaded() {
  modActive = false; const bank = lastRead?.bank; if (!bank) return;
  const o = getOriginal(), prof = store.get(profileId);
  if (o && o.bank.every((v, i) => v === bank[i])) return;
  const triple = [16, 32].every((off) => bank.slice(off, off + 16).every((v, i) => v === bank[i]));
  if (o && triple) { // a pedaleira ficou com um efeito do Modificado na RAM (ex.: recarregou o site)
    modActive = true;
    for (let n = 1; n <= prof.slots.length; n++) { try { if (buildBankForSlot(prof, n, o.bank).every((v, i) => v === bank[i])) { fsm.activeSlot = n; break; } } catch { /* efeito invalido */ } }
    if (fsm.mode === MODES.ORIGINAL) { log('info', 'A pedaleira estava com um efeito do Modificado: voltando ao original.'); setTimeout(restoreOriginal, 300); }
    return;
  }
  if (!o) saveOriginal(bank);
  else toast('O banco da pedaleira difere do original guardado. Se você o editou, grave em "Presets A/B/C" para atualizar o original.');
}
async function commitBank(next, titulo, opts = {}) {
  if (!lastRead || !link.lastBank) { log('block', 'Leia a pedaleira antes de gravar.'); return false; }
  if (!link.backupComplete) { log('block', 'Salve o backup completo antes de gravar (botão Salvar backup).'); return false; }
  if ($('readOnly').checked) { log('block', 'Desmarque "Somente leitura" para gravar.'); return false; }
  const d = diffBank(link.lastBank, next);
  if (!d.length) { log('info', 'Nada a gravar: banco igual ao da pedaleira.'); return true; }
  if (!opts.skipConfirm && !confirm(`${titulo}\n\nIsto GRAVA na memória permanente da pedaleira (banco A/B/C). Backup salvo: sim.\n\n${d.join('\n')}\n\nConfirmar?`)) { log('info', 'Gravação cancelada.'); return false; }
  try {
    await withProgress('Gravando na pedaleira', 4, async (say) => { say('gravando e conferindo'); await link.writeBank(next, true); }, 'Gravado e verificado');
    lastRead.bank = link.lastBank.slice(); bankEdit = null;
    modActive = false; saveOriginal(next);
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
let edPage = 1;
function renderSlots() {
  const p = store.get(profileId); if (!p) return;
  $('edPages').innerHTML = PAGES.map((x) => `<button class="${x.page === edPage ? 'on' : ''}" data-p="${x.page}">Página ${x.page}</button>`).join('');
  $('edPages').querySelectorAll('button').forEach((b) => (b.onclick = () => { edPage = +b.dataset.p; renderSlots(); }));
  const card = (n) => { const s = p.slots[n - 1], g = gestureOfSlot(n);
    return `<div class="slotcard ${fsm.activeSlot === n ? 'active' : ''}" style="--c:${s.color}"><b class="ttl">${GESTURE_LABEL[g.gesture]} ${g.key}</b>${s.empty
      ? `<button class="addfx" data-n="${n}">+ Adicionar efeito</button>`
      : `<div class="fxrow"><i class="dot"></i><span class="nm">${s.name}</span><button class="ico" data-edit="${n}" title="Trocar efeito">✎</button><button class="ico" data-del="${n}" title="Excluir do slot">🗑</button></div>`}</div>`; };
  $('slots').innerHTML = ['A', 'B'].map((k) => `<div class="slotcol"><h4>${k}</h4>${GESTURES.map((g) => card(slotFor(edPage, k, g))).join('')}</div>`).join('');
  $('slots').querySelectorAll('[data-n],[data-edit]').forEach((b) => (b.onclick = () => pickEffect(+(b.dataset.n || b.dataset.edit))));
  $('slots').querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => { const n = +b.dataset.del; if (!confirm(`Tirar "${p.slots[n - 1].name}" deste slot?`)) return; p.slots[n - 1] = { ...newSlot(n), name: '', empty: true }; store.save(); renderSlots(); renderDash(); }));
  renderPersist();
}
// ---------- Gravar na pedaleira (permanente): um efeito por pedal A/B/C, funciona sem o computador ----------
const PICK_KEY = 'cubebaby.persistPicks.v1';
function persistPicks() {
  const p = store.get(profileId), ok = (n) => n >= 1 && n <= p.slots.length && !p.slots[n - 1].empty;
  let saved = []; try { saved = JSON.parse(localStorage.getItem(PICK_KEY))?.[profileId] || []; } catch { /* sem escolha salva */ }
  const firstFull = p.slots.findIndex((s) => !s.empty) + 1;
  const defaults = [slotFor(1, 'A', 'single'), slotFor(1, 'B', 'single'), slotFor(2, 'A', 'single')];
  return [0, 1, 2].map((i) => (ok(saved[i]) ? saved[i] : ok(defaults[i]) ? defaults[i] : firstFull || 1));
}
function renderPersist() {
  const p = store.get(profileId); if (!p || !$('persistPicks')) return;
  const picks = persistPicks(), opts = (sel) => p.slots.map((s, i) => s.empty ? '' : `<option value="${i + 1}" ${i + 1 === sel ? 'selected' : ''}>${s.name} — ${gestureLabel(i + 1)} · pág. ${pageOfSlot(i + 1)}</option>`).join('');
  $('persistPicks').innerHTML = ['A', 'B', 'C'].map((k, i) => `<label class="fld">Pedal ${k}<select data-pp="${i}">${opts(picks[i])}</select></label>`).join('');
  $('persistPicks').querySelectorAll('select').forEach((el) => (el.onchange = () => {
    const all = (() => { try { return JSON.parse(localStorage.getItem(PICK_KEY)) || {}; } catch { return {}; } })();
    const cur = persistPicks(); cur[+el.dataset.pp] = +el.value; all[profileId] = cur; localStorage.setItem(PICK_KEY, JSON.stringify(all));
  }));
  const has = p.slots.some((s) => !s.empty);
  $('btnPersist').disabled = !has;
  $('persistMsg').textContent = !has ? 'Coloque pelo menos um efeito nos slots.' : !lastRead ? 'Conecte e leia a pedaleira (Configuração › Conexão) para gravar.' : !link.backupComplete ? 'Salve o backup completo antes de gravar (Configuração › Conexão).' : '';
}
$('btnPersist').onclick = async () => {
  if (!lastRead || !link.lastBank) return log('block', 'Leia a pedaleira antes de gravar (Configuração › Conexão).');
  if (!link.backupComplete) return log('block', 'Salve o backup completo antes de gravar (botão Salvar backup).');
  if ($('readOnly').checked) { if (!confirm('A gravação está bloqueada (Somente leitura). Liberar agora?')) return; $('readOnly').checked = false; $('readOnly').dispatchEvent(new Event('change')); }
  const o = getOriginal(); if (!o) return log('block', 'Banco original ausente: leia a pedaleira de novo.');
  const prof = store.get(profileId), picks = persistPicks();
  let next; try { next = buildPersistentBank(prof, picks, o.bank); } catch (e) { return log('block', e.message); }
  const names = picks.map((n, i) => `Pedal ${'ABC'[i]}: ${prof.slots[n - 1].name}`).join('\n');
  busy++;
  try {
    // A RAM pode estar com um efeito do Modificado: o banco atual e o que a pedaleira mostra agora (vai ser substituido inteiro).
    link.lastBank = await link.readMem(5, 0, 48, true);
    const ok = await commitBank(next, `Gravar na pedaleira (permanente)\n${names}`);
    if (!ok) return;
    modActive = false; fsm.activeSlot = null;
    try { const st = await link.readLive(true); if (st.mode !== 1 && !(st.mode & 0x80)) await link.pokeLive('mode', 1); live = await link.setLive('preset', 0); } catch (e) { log('info', 'Gravado; não consegui selecionar o preset A: ' + e.message); }
    fsm.mode = MODES.ORIGINAL; renderMode();
    $('persistMsg').textContent = `Gravado e conferido em ${new Date().toLocaleString()}. Pode tirar o USB: os pedais A/B/C tocam esses efeitos.`;
    toast('Gravado na pedaleira: pode tirar o USB', 'ok');
    log('info', 'Banco permanente gravado a partir do Modificado: ' + names.replace(/\n/g, ' · '));
  } catch (e) { log('block', 'Gravação falhou: ' + e.message); }
  finally { busy--; }
};
function pickEffect(n) {
  const p = store.get(profileId), g = gestureOfSlot(n);
  openModal({ title: `Efeito para ${GESTURE_LABEL[g.gesture]} ${g.key} · página ${g.page}`, actions: [{ label: 'Cancelar' }],
    body: `<div class="pick">${lib.items.map((e) => `<button class="pickitem" data-id="${e.id}" style="--c:${e.color}"><i class="dot"></i><b>${e.name}</b><small>${e.category}</small></button>`).join('')}</div><p class="muted">Para criar ou mudar um efeito, use a aba <b>Pedaleira</b>.</p>` });
  $('modalBody').querySelectorAll('.pickitem').forEach((b) => (b.onclick = () => {
    const e = lib.get(b.dataset.id); p.slots[n - 1] = slotFromEffect(n, e); store.save(); closeModal(); renderSlots(); renderDash();
    toast(`“${e.name}” em ${GESTURE_LABEL[g.gesture]} ${g.key} (página ${g.page})`, 'ok');
    if (modActive && fsm.activeSlot === n) queueApply(n);
  }));
}
const gestureLabel = (n) => { const g = gestureOfSlot(n); return `${GESTURE_LABEL[g.gesture]} ${g.key}`; };
function renderEditor() {
  const p = store.get(profileId); if (!p) return; const s = p.slots[selSlot - 1];
  $('edTitle').textContent = `#${s.slot} · página ${pageOfSlot(s.slot)} · ${gestureLabel(s.slot)}`;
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
  $('fxList').querySelectorAll('.fxitem').forEach((el) => { el.onclick = () => { selFx = el.dataset.id; renderFxLib(); }; el.ondblclick = () => openFxEditor(el.dataset.id); });
}
function renderFxForm() { /* edicao agora e no pop-up (openFxEditor) */ }
// Pop-up de edicao do efeito: mexe numa copia; "Salvar alterações" grava, "Descartar" desfaz.
function openFxEditor(id, isNew = false) {
  const orig = lib.get(id); if (!orig) return; const d = structuredClone(orig);
  const irLbl = () => (d.irSlot == null ? 'o do preset original' : d.irSlot ? irName(d.irSlot - 1) : 'desligado');
  const tag = (k) => (k === 'mod' ? modKind(d.mod) : k === 'irSlot' ? irLbl() : '');
  const knob = (k, l, lo, hi, dis = false) => `<div class="knob ${dis ? 'dis' : ''}"><div><span>${l} <i data-tag="${k}">${tag(k)}</i></span><span>${lo}–${hi}</span></div><div class="kin"><input type="number" data-k="${k}" min="${lo}" max="${hi}" value="${d[k] ?? 0}" ${dis ? 'disabled' : ''}>${potHtml(d[k] ?? 0, lo, hi, `data-pk="${k}"`)}</div></div>`;
  const draw = () => {
    const vol = d.volume !== null && d.volume !== undefined;
    $('modalBody').innerHTML = `<div class="row"><label class="fld inline" style="flex:1">Nome <input id="fName" value="${d.name}"></label><label class="fld inline">Cor <input type="color" id="fCol" value="${d.color}"></label></div>
      <div class="row"><label class="fld inline" style="flex:2">Descrição <input id="fDesc" value="${d.description || ''}"></label><label class="fld inline" style="flex:1">Categoria <input id="fCat" value="${d.category}"></label></div>
      <div class="knobs">${SLOT_FIELDS.map(([k, l, lo, hi]) => knob(k, l, lo, hi)).join('')}${knob('volume', 'Volume', 0, 127, !vol)}</div>
      <label class="switch"><input type="checkbox" id="fVolOn" ${vol ? 'checked' : ''}><span class="track"></span><span class="lbl">Definir volume (desligado = mantém o volume original do preset)</span></label><div id="fWarn" class="warn"></div>`;
    const warn = () => ($('fWarn').textContent = validateSlot(d).filter((m) => !/não disponível/.test(m)).join(' | '));
    $('fName').oninput = (ev) => (d.name = ev.target.value); $('fDesc').oninput = (ev) => (d.description = ev.target.value);
    $('fCat').oninput = (ev) => (d.category = ev.target.value); $('fCol').oninput = (ev) => (d.color = ev.target.value);
    $('fVolOn').onchange = (ev) => { d.volume = ev.target.checked ? (d.volume ?? 80) : null; draw(); };
    const setK = (k, v) => { d[k] = v; $('modalBody').querySelector(`input[data-k="${k}"]`).value = v; const t = $('modalBody').querySelector(`[data-tag="${k}"]`); if (t) t.textContent = tag(k); warn(); };
    $('modalBody').querySelectorAll('input[data-k]').forEach((el) => (el.onchange = () => { const v = Math.max(+el.min, Math.min(+el.max, Math.round(+el.value || 0))); setK(el.dataset.k, v); const p = $('modalBody').querySelector(`.pot[data-pk="${el.dataset.k}"] .pmark`); if (p) p.style.transform = `rotate(${potDeg(v, +el.min, +el.max)}deg)`; }));
    $('modalBody').querySelectorAll('.pot').forEach((el) => { const k = el.dataset.pk; if (k === 'volume' && (d.volume == null)) return; bindPot(el, () => d[k] ?? 0, (v) => setK(k, v)); });
    warn();
  };
  openModal({ title: isNew ? 'Novo efeito' : 'Editar efeito', cls: 'wide', actions: [
    { label: 'Descartar', onClick: () => { if (isNew) { lib.remove(id); selFx = lib.items[0]?.id; renderFxLib(); } } },
    { label: 'Salvar alterações', primary: true, onClick: () => { if (!d.name.trim()) { toast('Dê um nome ao efeito', 'bad'); return true; } const { id: _, ...patch } = d; lib.update(id, patch); renderFxLib(); toast('Efeito salvo', 'ok'); } }] , body: '' });
  draw();
}
function renderFxTable() {
  $('fxTable').innerHTML = `<table><tr><th>Efeito</th><th>Status</th></tr>${Object.keys(NATIVE_EFFECTS).map((k) => { const st = effectStatus(k); return `<tr><td>${k}</td><td class="${st.native ? '' : 'na'}">${st.label}</td></tr>`; }).join('')}</table><p class="muted">Alternativas para efeitos não nativos: ${ALTERNATIVES.join('; ')}.</p>`;
}
$('fxNew').onclick = () => { selFx = lib.add({ name: 'Novo efeito' }).id; renderFxLib(); openFxEditor(selFx, true); };
$('fxEdit').onclick = () => selFx && openFxEditor(selFx);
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
async function irCommit(sector, titulo, slotArg) {
  if (!link.backupComplete) return log('block', 'Salve o backup completo antes (botão Salvar backup, aba Pedaleira).');
  if ($('readOnly').checked) return log('block', 'Desmarque "Somente leitura" para gravar.');
  const slot = slotArg ?? +$('irSlot').value - 1;
  if (!confirm(`${titulo} no slot Cab ${slot + 1}?

O setor de ROM do IR será APAGADO e regravado. Backup salvo: sim. Se a leitura de volta divergir, o IR anterior é restaurado.

Confirmar?`)) return log('info', 'Gravação de IR cancelada.');
  $('irWrite').disabled = $('irRestore').disabled = true;
  try { await withProgress('Gravando o IR (ROM)', 15, async (say) => { say('apagando e gravando o setor'); await link.writeIrRom(slot, sector, true); }, 'IR gravado e verificado'); log('info', `IR gravado e verificado por leitura de volta no slot Cab ${slot + 1}.`); toast(`IR gravado no Cab ${slot + 1}`, 'ok'); }
  catch (e) { log('block', 'Gravação de IR falhou: ' + e.message); renderIrWrite(); renderIrGrid(); return false; }
  renderIrWrite(); renderIrGrid(); return true;
}
// ---------- Gabinetes (IR): 8 posicoes na pedaleira + biblioteca de IRs (banco, sincronizado) ----------
const IRN_KEY = 'cubebaby.irnames.v1', IRL_KEY = 'cubebaby.irlib.v1';
const irNames = () => { try { return JSON.parse(localStorage.getItem(IRN_KEY)) || []; } catch { return []; } };
const irName = (k) => irNames()[k] || 'Cab ' + (k + 1);
const setIrName = (k, v) => { const n = irNames(); n[k] = String(v).trim().slice(0, 28); localStorage.setItem(IRN_KEY, JSON.stringify(n)); };
const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const irLib = () => { try { return JSON.parse(localStorage.getItem(IRL_KEY)) || []; } catch { return []; } };
const saveIrLib = (l) => localStorage.setItem(IRL_KEY, JSON.stringify(l));
const sameSector = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
// IR "vazio": impulso unico = resposta plana (sem gabinete). Usado ao excluir o IR de uma posicao.
const NEUTRAL_IR = (() => { const s = new Float32Array(512); s[0] = 0.97; return buildIrSector(s); })();
// Guarda na biblioteca os IRs lidos da pedaleira (uma vez), para poder voltar a eles.
function seedIrLib() {
  if (!link.readIr) return; const lib = irLib(); let add = 0;
  link.readIr.forEach((sec, k) => { if (!sameSector(sec, NEUTRAL_IR) && !lib.some((x) => sameSector(unb64(x.sector), sec))) { lib.push({ id: Math.random().toString(36).slice(2, 10), name: 'Original Cab ' + (k + 1), sector: b64(sec), at: new Date().toISOString() }); add++; } });
  if (add) saveIrLib(lib);
}
function irCurve(sector) { // resposta em frequencia (40 pontos log 80 Hz..16 kHz), normalizada em dB
  const { samples } = parseIrSector(sector), N = 40, out = [];
  for (let i = 0; i < N; i++) {
    const f = 80 * Math.pow(16000 / 80, i / (N - 1)), w = (2 * Math.PI * f) / 48000; let re = 0, im = 0;
    for (let n = 0; n < samples.length; n++) { re += samples[n] * Math.cos(w * n); im -= samples[n] * Math.sin(w * n); }
    out.push(20 * Math.log10(Math.hypot(re, im) + 1e-9));
  }
  const mx = Math.max(...out); return out.map((v) => Math.max(-36, v - mx));
}
function curveSvg(curves, axis = true) {
  const W = 220, H = 64, path = (c) => c.map((v, i) => `${i ? 'L' : 'M'}${((i / (c.length - 1)) * W).toFixed(1)},${((-v / 36) * (H - 6) + 3).toFixed(1)}`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="ircurve" preserveAspectRatio="none"><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" class="grid"/>${curves.map((c) => `<path d="${path(irCurve(c.sector))}" class="${c.cls || ''}"/>`).join('')}</svg>${axis ? '<div class="irax"><span>grave</span><span>médio</span><span>agudo</span></div>' : ''}`;
}
function irWav(sector) { // WAV float 32 bits, 48 kHz, mono (512 amostras)
  const { samples } = parseIrSector(sector), n = samples.length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf), w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 3, true); dv.setUint16(22, 1, true); dv.setUint32(24, 48000, true); dv.setUint32(28, 192000, true); dv.setUint16(32, 4, true); dv.setUint16(34, 32, true); w(36, 'data'); dv.setUint32(40, n * 4, true);
  samples.forEach((v, i) => dv.setFloat32(44 + i * 4, v, true)); return new Uint8Array(buf);
}
const fileName = (s) => s.replace(/[^\w\-]+/g, '_');
function irUsers(k) {
  const u = []; const ob = getOriginal()?.bank || (lastRead && (link.lastBank || lastRead.bank)); if (!ob) return u;
  const pr = decodePresetBank(ob); pr.forEach((p, i) => { if (p.cabinet === k + 1) u.push('Preset ' + 'ABC'[i]); });
  const fx = store.get(profileId)?.slots.filter((s) => !s.empty && (s.irSlot == null ? pr[0].cabinet : s.irSlot) === k + 1).length; if (fx) u.push(fx + ' efeito(s) do Modificado');
  return u;
}
const ICO = { edit: '✎', del: '🗑', dl: '⬇' };
function renderIrGrid() {
  seedIrLib(); const irs = link.lastIr;
  $('irGrid').innerHTML = Array.from({ length: 8 }, (_, k) => { const sec = irs?.[k], users = irUsers(k), empty = sec && sameSector(sec, NEUTRAL_IR);
    return `<div class="ircard"><div class="irhead"><b>${k + 1}</b><span class="nm">${empty ? '<i class="muted">vazio</i>' : irName(k)}</span>
      <button class="ico" data-iredit="${k}" title="Editar (nome / trocar o IR)" ${sec ? '' : 'disabled'}>${ICO.edit}</button></div>
      ${sec ? curveSvg([{ sector: sec }]) : '<div class="irempty">leia a pedaleira para ver</div>'}
      <small class="muted">${users.length ? 'Usado por: ' + users.join(', ') : 'Não usado agora'}</small></div>`; }).join('');
  $('irGrid').querySelectorAll('[data-iredit]').forEach((b) => (b.onclick = () => irEdit(+b.dataset.iredit)));
  $('irGrid').querySelectorAll('[data-irdl]').forEach((b) => (b.onclick = () => { const k = +b.dataset.irdl; dl(`cab${k + 1}-${fileName(irName(k))}.wav`, irWav(link.lastIr[k]), 'audio/wav'); }));
  $('irGrid').querySelectorAll('[data-irdel]').forEach((b) => (b.onclick = async () => { const k = +b.dataset.irdel; if (!irGate()) return; if (await irCommit(NEUTRAL_IR, `Tirar o IR "${irName(k)}" (a posição fica vazia, sem gabinete; a biblioteca não muda)`, k)) { setIrName(k, ''); renderIrGrid(); } }));
  renderIrLib();
}
// Libera a gravacao do IR: precisa da leitura, backup completo e "Somente leitura" desligado (com atalhos).
function irGate() {
  if (!lastRead || !link.lastIr) { toast('Leia a pedaleira primeiro (Conexão).', 'bad'); return false; }
  if (!link.backupComplete) { if (confirm('Para gravar IR é preciso salvar o backup completo primeiro. Salvar agora?')) $('btnSaveBackup').click(); return false; }
  if ($('readOnly').checked) { if (!confirm('A gravação está bloqueada (Somente leitura). Liberar agora?')) return false; $('readOnly').checked = false; $('readOnly').dispatchEvent(new Event('change')); }
  return true;
}
function irEdit(k) {
  const lib = irLib(), cur = link.lastIr[k]; let pick = null;
  openModal({ title: `Gabinete ${k + 1}`, actions: [{ label: 'Descartar' }, { label: 'Salvar alterações', primary: true, onClick: async () => {
      const name = $('ieName').value.trim();
      if (pick) { const it = irLib().find((x) => x.id === pick); if (!it || !irGate()) return true; closeModal(); if (await irCommit(unb64(it.sector), `Trocar o gabinete ${k + 1} por "${it.name}"`, k)) { setIrName(k, name || it.name); renderIrGrid(); } return true; }
      setIrName(k, name); renderIrGrid(); toast('Nome salvo', 'ok'); } }],
    body: `<label class="fld">Nome <input id="ieName" value="${sameSector(cur, NEUTRAL_IR) ? '' : irName(k)}"></label><p class="muted">Trocar por um IR da biblioteca (opcional):</p>
      <div class="pick irpick">${lib.map((x) => `<button class="pickitem irpi ${sameSector(unb64(x.sector), cur) ? 'cur' : ''}" data-id="${x.id}"><b>${x.name}</b>${curveSvg([{ sector: unb64(x.sector) }], false)}</button>`).join('') || '<p class="muted">Biblioteca vazia: importe um WAV abaixo.</p>'}</div>` });
  $('modalBody').querySelectorAll('.irpi').forEach((b) => (b.onclick = () => { pick = pick === b.dataset.id ? null : b.dataset.id; $('modalBody').querySelectorAll('.irpi').forEach((x) => x.classList.toggle('sel', x.dataset.id === pick)); if (pick) $('ieName').value = irLib().find((x) => x.id === pick).name; }));
}
// Biblioteca de IRs
let irPending = null;
function renderIrLib() {
  const lib = irLib();
  $('irLibBar').innerHTML = irPending ? `<span class="muted">${irPending.name}</span>${curveSvg([{ sector: irPending.sector, cls: 'new' }], false)}<button class="primary" id="irImpGo">Importar</button><button id="irImpNo">Descartar</button>` : '';
  if (irPending) { $('irImpGo').onclick = () => { const l = irLib(); l.push({ id: Math.random().toString(36).slice(2, 10), name: irPending.name, sector: b64(irPending.sector), at: new Date().toISOString() }); saveIrLib(l); toast(`"${irPending.name}" importado`, 'ok'); irPending = null; $('irLibFile').value = ''; renderIrLib(); };
    $('irImpNo').onclick = () => { irPending = null; $('irLibFile').value = ''; renderIrLib(); }; }
  $('irLib').innerHTML = lib.length ? lib.map((x) => `<div class="irlibitem"><div class="irhead"><span class="nm">${x.name}</span><button class="ico" data-lren="${x.id}" title="Renomear">${ICO.edit}</button><button class="ico" data-ldl="${x.id}" title="Exportar WAV">${ICO.dl}</button><button class="ico" data-ldel="${x.id}" title="Excluir da biblioteca">${ICO.del}</button></div>${curveSvg([{ sector: unb64(x.sector) }], false)}</div>`).join('') : '<p class="muted">Nenhum IR na biblioteca. Leia a pedaleira (os 8 originais entram aqui) ou importe um WAV.</p>';
  const it = (id) => irLib().find((x) => x.id === id);
  $('irLib').querySelectorAll('[data-lren]').forEach((b) => (b.onclick = () => { const l = irLib(), x = l.find((y) => y.id === b.dataset.lren), v = prompt('Nome do IR', x.name); if (!v) return; x.name = v.trim().slice(0, 40); saveIrLib(l); renderIrLib(); }));
  $('irLib').querySelectorAll('[data-ldl]').forEach((b) => (b.onclick = () => { const x = it(b.dataset.ldl); dl(fileName(x.name) + '.wav', irWav(unb64(x.sector)), 'audio/wav'); }));
  $('irLib').querySelectorAll('[data-ldel]').forEach((b) => (b.onclick = () => { const x = it(b.dataset.ldel); if (!confirm(`Excluir "${x.name}" da biblioteca? (a pedaleira não muda)`)) return; saveIrLib(irLib().filter((y) => y.id !== x.id)); renderIrLib(); }));
}
$('irLibFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) { irPending = null; return renderIrLib(); }
  try { const wav = parseWav(new Uint8Array(await f.arrayBuffer())), v = validateIr(wav); if (!v.ok) throw new Error(v.errors.join('; '));
    const sector = convertIr(wav); if (!validateIrSector(sector).ok) throw new Error('IR inválido depois da conversão');
    irPending = { name: f.name.replace(/\.wav$/i, '').slice(0, 40), sector };
  } catch (err) { irPending = null; e.target.value = ''; toast('WAV inválido: ' + err.message, 'bad'); }
  renderIrLib();
};
renderIrGrid();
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

// ---------- Efeito direto pelo dashboard ----------
async function activateSlot(n) {
  if (store.get(profileId).slots[n - 1]?.empty) return toast('Slot vazio: adicione um efeito no Editor de slots.', 'bad');
  if (!pedalReady()) return; if (!getOriginal()) return toast('Leia a pedaleira antes (Configuração › Conexão).', 'bad');
  if (fsm.mode !== MODES.MODIFICADO) return;
  if (!modActive && live && live.preset <= 2) origPreset = live.preset;
  try { await withProgress(slotName(n), 1.5, async (say) => { say('enviando à pedaleira (só RAM)'); for (let t = 0; t < 60 && applying; t++) await sleepMs(50); await applyEffect(n); }, slotName(n) + ' ativo'); }
  catch (e) { log('block', 'Falha ao ativar o efeito: ' + e.message); }
}
// Tap tempo (pedal C ou botao TAP): muda so o TIME do delay do efeito atual, aplica na pedaleira e salva no efeito.
let tapTimer = null;
function tapTick(at = performance.now()) { renderTap(tapper.tap(at)); const b = $('tapBtn'); if (b) { b.classList.add('on'); setTimeout(() => b.classList.remove('on'), 120); } clearTimeout(tapTimer); tapTimer = setTimeout(applyTap, 1200); }
async function applyTap() {
  const r = tapper.result(), n = fsm.activeSlot; if (!r) return;
  if (!n) return toast('Escolha um efeito antes de marcar o tap', 'bad');
  const step = delayStepFromMs(r.ms), ms = Math.round(msFromDelayStep(step)), s = store.get(profileId).slots[n - 1];
  const patch = { delayTime: step }; if (!s.delayMix) Object.assign(patch, { delayMix: 40, delayFb: s.delayFb || 35 }); // efeito sem delay ganha um delay audivel
  store.updateSlot(profileId, n, patch); tapper.reset();
  if (link.input && link.output && modActive) queueApply(n);
  log('info', `Tap: delay do efeito ${n} (${slotName(n)}) = ${ms} ms (passo ${step}), salvo.`); toast(`Delay ${ms} ms salvo em ${slotName(n)}`, 'ok');
}
// ---------- Tap tempo ----------
function renderTap(r) {
  $('tapOut').innerHTML = r ? `<b>${r.bpm} BPM</b> · ${r.ms} ms · delay ${Math.round(msFromDelayStep(delayStepFromMs(r.ms)))} ms (passo ${delayStepFromMs(r.ms)} de 31)` : 'Toque no C pelo menos 2 vezes.';
}
$('tapBtn').onclick = () => tapTick();

// ---------- Dashboard: acesso rapido ----------
const PRESET_LABELS = [['type', 'Tipo (amp)'], ['gain', 'Ganho'], ['tone', 'Tom'], ['reverb', 'Reverb'], ['feedback', 'Feedback do delay'], ['volume', 'Volume'], ['time', 'Tempo do delay'], ['mix', 'Mix do delay'], ['modulation', 'Modulação'], ['cabinet', 'Cabinet (IR)']];
const kv = (rows) => `<div class="kv">${rows.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;
let liveKind = 'live', live = null, busy = 0, prevMode = 1, lastPreset = 0;
const pedalReady = () => { if (!link.input || !link.output) { toast('Conecte a pedaleira (Configuração › Conexão).', 'bad'); return false; } return true; };
function markLive() { if (live && live.preset <= 2) lastPreset = live.preset; const md = live ? live.mode & 1 : -1; document.querySelectorAll('#dPresets .stomp').forEach((b) => b.classList.toggle('on', !!live && md === 1 && +b.dataset.i === live.preset)); $('dEdit').classList.toggle('on', md === 0 && liveKind === 'edit'); $('dLive').classList.toggle('on', md === 0 && liveKind === 'live'); $('dTuner').classList.toggle('on', !!live && (live.mode & 0x80) !== 0); }
async function syncLive() { try { if (link.input && link.output) { live = await link.readLive(); markLive(); if (link.signatureSeen) pedalLoop(); } } catch { /* sem pedaleira */ } }
// O acompanhamento da pedaleira (preset/modo/afinador/pedais) e feito pelo pedalLoop.
const NO_CMD = '<p class="muted">O site ainda <b>não consegue acionar</b> isso na pedaleira: não existe comando conhecido (troca de programa MIDI foi testada e a pedaleira ignorou). Próximo passo: capturar o que o CubeSuite oficial envia.</p>';
const PN_KEY = 'cubebaby.presetNames.v1';
const presetNames = () => { try { return JSON.parse(localStorage.getItem(PN_KEY)) || ['', '', '']; } catch { return ['', '', '']; } };
function renderDash() {
  const presets = lastRead ? decodePresetBank(lastRead.bank) : null;
  const pn = presetNames();
  $('dPresets').innerHTML = ['A', 'B', 'C'].map((l, i) => `<div class="stompcell"><button class="stomp named" data-i="${i}"><i></i><b>${l}</b><span class="nm">${pn[i] || (presets ? 'amp ' + presets[i].type : 'preset')}</span></button></div>`).join('');
  $('dNote').textContent = presets ? '' : 'Leia a pedaleira (Configuração › Conexão) para ver os valores de cada preset.';
  $('dPresets').querySelectorAll('button.stomp').forEach((b) => (b.onclick = async () => {
    const i = +b.dataset.i;
    if (!pedalReady()) return;
    const off = live && live.mode === 1 && live.preset === i; // tocar no ativo = nenhum preset (como na pedaleira)
    try { const st = await withProgress(off ? 'Nenhum preset' : 'Preset ' + 'ABC'[i], 2, async (say) => { say('enviando à pedaleira'); busy++; try { return await link.setLive('preset', off ? 0xff : i); } finally { busy--; } }, off ? 'Nenhum preset selecionado' : 'Pedaleira no preset ' + 'ABC'[i]); live = st; markLive(); log('info', off ? 'Nenhum preset (tudo desligado) confirmado.' : 'Preset ' + 'ABC'[i] + ' acionado na pedaleira e confirmado por leitura.'); }
    catch (e) { log('block', 'Falha ao trocar preset: ' + e.message); }
  }));
  markLive();
  const prof = store.get(profileId);
  // Modificado: pagina atual com 6 botoes estilo pedal (A e B: toque/duplo/longo) + C = TAP. Clicou = toca na pedaleira.
  const pg = fsm.page;
  $('dPageTabs').innerHTML = PAGES.map((x) => `<button class="${x.page === pg ? 'on' : ''}" data-p="${x.page}">Página ${x.page} · ${x.page === 1 ? 'limpos' : 'drive'} <small>${x.page === 1 ? 'A+B' : 'B+C'}</small></button>`).join('');
  $('dPageTabs').querySelectorAll('button').forEach((b) => (b.onclick = () => setPage(+b.dataset.p)));
  const cell = (n) => { const s = prof.slots[n - 1]; return `<div class="stompcell"><b class="ttl">${GESTURE_LABEL[gestureOfSlot(n).gesture]}</b><button class="stomp slotst named ${fsm.activeSlot === n ? 'on' : ''} ${s.empty ? 'empty' : ''}" data-n="${n}" style="--c:${s.color}"><i></i><span class="nm">${s.empty ? 'vazio' : s.name}</span></button></div>`; };
  const act = fsm.activeSlot ? prof?.slots[fsm.activeSlot - 1] : null;
  $('dSlots').innerHTML = !prof ? '' : ['A', 'B'].map((k) => `<div class="fscol"><h4>${k}</h4>${GESTURES.map((g) => cell(slotFor(pg, k, g))).join('')}</div>`).join('');
  $('tapCur').textContent = act ? `delay de “${act.name}”: ${act.delayMix ? Math.round(msFromDelayStep(act.delayTime)) + ' ms' : 'desligado'}` : 'escolha um efeito';
  $('dSlots').querySelectorAll('button.slotst').forEach((b) => (b.onclick = () => activateSlot(+b.dataset.n)));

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
$('sySave').onclick = async () => {
  const url = ($('syUrl').value.trim() || DEFAULT_URL).replace(/\/$/, ''); setCfg(url, $('syKey').value.trim());
  $('syState').textContent = 'acordando o servidor (até 1 min)…';
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 75000);
    const h = await fetch(url + '/api/health', { signal: ctl.signal }).then((r) => r.json()).finally(() => clearTimeout(t));
    if (!h.ok) { $('syState').textContent = 'servidor no ar, mas o banco falhou: ' + (h.mongo || '?'); return; }
  } catch { $('syState').textContent = 'servidor não respondeu (fora do ar ou endereço errado)'; return; }
  $('syState').textContent = 'sincronizando…'; const ch = await pullAll(() => location.reload()); if (!ch) renderSync();
  if (syncStatus.state === 'erro' && /401/.test(syncStatus.msg)) $('syState').textContent = 'chave da API errada (confira a API_KEY no Render)';
};
renderSync();
