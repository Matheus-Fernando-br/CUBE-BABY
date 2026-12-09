import { MidiLink } from './midi.js';
import { FootswitchFSM, MODES, GESTURE_SLOT } from './fsm.js';
import { ProfileStore } from './store.js';
import { validateSlot, NATIVE_EFFECTS, effectStatus, ALTERNATIVES, modKind } from './model.js';
import { parseWav, validateIr, convertIr } from './ir.js';
import { buildBackup, verifyBackup, bankFromBackup } from './backup.js';
import { decodePresetBank, encodePresetBank, validateBank, PRESET_FIELDS, PRESET_LIMITS, PRESET_ORDER } from './protocol.js';

const $ = (id) => document.getElementById(id);
const logLines = [];
function log(kind, msg) {
  const line = `${new Date().toISOString().slice(11, 23)} ${kind.toUpperCase().padEnd(5)} ${msg}`;
  logLines.push(line);
  const d = document.createElement('div'); d.className = kind; d.textContent = line; $('log').appendChild(d); $('log').scrollTop = 1e9;
}

const store = new ProfileStore();
const link = new MidiLink(log);
let profileId = store.profiles[0].id, selSlot = 1, lastIr = null;

// ---------- FSM ----------
const fsm = new FootswitchFSM({}, (ev) => {
  log('info', 'FSM ' + JSON.stringify(ev));
  if (ev.type === 'mode') renderMode();
  if (ev.type === 'tuner') $('tunerBar').classList.toggle('hidden', !ev.active);
  if (ev.type === 'slot') { selSlot = ev.slot; renderSlots(); renderEditor(); }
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
function renderMode() {
  const m = fsm.mode === MODES.MODIFICADO;
  $('modeBadge').textContent = fsm.mode; $('modeBadge').className = 'badge ' + (m ? 'modificado' : 'original');
  $('slotHint').textContent = m ? 'Toque: A/B/C = slots 1-3 · Duplo: 4-6 · Longo: 7-9 · A+B longo volta ao ORIGINAL · B+C longo = afinador' : 'Comportamento de fábrica preservado. A+B longo entra em MODIFICADO.';
  renderSlots();
}
$('btnToggleMode').onclick = () => { fsm.mode = fsm.mode === MODES.ORIGINAL ? MODES.MODIFICADO : MODES.ORIGINAL; log('info', 'modo ' + fsm.mode); renderMode(); };
$('btnTuner').onclick = () => { fsm.tunerActive = !fsm.tunerActive; $('tunerBar').classList.toggle('hidden', !fsm.tunerActive); };
$('btnOriginal').onclick = () => { fsm.mode = MODES.ORIGINAL; renderMode(); log('info', 'Voltar ao original: modo ORIGINAL no dashboard. Restaurar a memória exige backup válido (bloqueado até validar protocolo).'); };

// ---------- MIDI ----------
function refreshGate() {
  const id = link.identity();
  const reasons = [];
  if ($('readOnly').checked) reasons.push('modo somente leitura');
  if (!id.ok) reasons.push(...id.reasons);
  if (!link.backupComplete) reasons.push('gravação do banco exige backup completo salvo');
  reasons.push('erase/IR/firmware sempre bloqueados');
  $('gate').textContent = 'Restrições: ' + reasons.join(' · ');
  $('connBadge').textContent = link.input || link.output ? 'porta selecionada' : 'desconectada';
  $('connBadge').className = 'badge ' + (link.input ? 'on' : 'off');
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
    lastRead = await link.readAll(manual, (s) => log('info', 'lido: ' + s));
    const bank = decodePresetBank(lastRead.bank);
    $('readOut').textContent = `Dispositivo: ${lastRead.nameVersion.name}\n` + bank.map((p) => `${p.name}: type=${p.type} gain=${p.gain} tone=${p.tone} rev=${p.reverb} fb=${p.feedback} vol=${p.volume} time=${p.time} mix=${p.mix} mod=${p.modulation} cab=${p.cabinet} secoes(ir/delay/tone)=${p.irSection}/${p.delaySection}/${p.toneSection}`).join('\n');
    link.backupComplete = false; bankEdit = null; renderBank(); refreshGate();
    log('info', 'Leitura completa (banco 48 B lido 2x iguais + 8 IR). Nada foi gravado. Salve o backup para liberar a gravação.');
  } catch (e) { log('block', 'Leitura falhou: ' + e.message); }
};
$('btnSaveBackup').onclick = async () => {
  const b = await buildBackup({ presetBank48: lastRead?.bank, irSectors: lastRead?.ir || [], sysexLog: link.captured, device: { input: link.input?.name, output: link.output?.name, board: link.boardRevision }, diagnostics: { ua: navigator.userAgent, at: new Date().toISOString() } });
  if (!b.complete) log('info', 'Backup PARCIAL salvo (faltam: ' + b.missing.join(', ') + '). Não habilita escrita.');
  else { link.backupComplete = true; log('info', 'Backup completo salvo: gravação do banco liberada (desmarque Somente leitura).'); refreshGate(); renderBank(); }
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
async function commitBank(next, titulo) {
  if (!lastRead || !link.lastBank) return log('block', 'Leia a pedaleira antes de gravar.');
  if (!link.backupComplete) return log('block', 'Salve o backup completo antes de gravar (botão Salvar backup).');
  if ($('readOnly').checked) return log('block', 'Desmarque "Somente leitura" para gravar.');
  const d = diffBank(link.lastBank, next);
  if (!d.length) return log('info', 'Nada a gravar: banco igual ao da pedaleira.');
  if (!confirm(`${titulo}\n\nIsto GRAVA na memória permanente da pedaleira (banco A/B/C). Backup salvo: sim.\n\n${d.join('\n')}\n\nConfirmar?`)) return log('info', 'Gravação cancelada.');
  try {
    const r = await link.writeBank(next, true);
    lastRead.bank = link.lastBank.slice(); bankEdit = null; renderBank();
    $('readOut').textContent = `Dispositivo: ${lastRead.nameVersion.name}\n` + decodePresetBank(lastRead.bank).map((p) => `${p.name}: ${PRESET_FIELDS.map((f) => f + '=' + p[f]).join(' ')}`).join('\n');
    log('info', `Gravado e verificado por leitura de volta (${d.length} alteração(ões)). Backup original continua válido para restaurar.`);
  } catch (e) { log('block', 'Gravação falhou: ' + e.message); bankEdit = null; renderBank(); }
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
  $('selProfile').innerHTML = store.profiles.map((p) => `<option value="${p.id}" ${p.id === profileId ? 'selected' : ''}>${p.name}</option>`).join('');
  renderSlots(); renderEditor();
}
function renderSlots() {
  const p = store.get(profileId); if (!p) return;
  $('slots').innerHTML = p.slots.map((s) => `<div class="slot ${s.slot === selSlot ? 'sel' : ''} ${fsm.activeSlot === s.slot ? 'active' : ''}" data-n="${s.slot}" style="border-left:6px solid ${s.color}">
    <b>${s.slot}. ${s.name}</b><span>${gestureLabel(s.slot)} · ${s.category}${s.reservedEffect ? ' · reservado' : ''}</span></div>`).join('');
  $('slots').querySelectorAll('.slot').forEach((el) => (el.onclick = () => { selSlot = +el.dataset.n; renderSlots(); renderEditor(); }));
}
const gestureLabel = (n) => { for (const g of Object.keys(GESTURE_SLOT)) for (const k of Object.keys(GESTURE_SLOT[g])) if (GESTURE_SLOT[g][k] === n) return `${g === 'single' ? 'toque' : g === 'double' ? 'duplo' : 'longo'} ${k}`; };
const FIELDS = [['type', 'TYPE (preamp)', 1, 9], ['gain', 'GAIN', 0, 15], ['tone', 'TONE', 0, 15], ['mod', 'MOD', 0, 15], ['delayTime', 'TIME', 0, 15], ['delayFb', 'FB', 0, 15], ['delayMix', 'MIX', 0, 15], ['reverb', 'REVERB', 0, 15], ['irSlot', 'IR CAB (0=off)', 0, 8]];
function renderEditor() {
  const p = store.get(profileId); if (!p) return; const s = p.slots[selSlot - 1];
  $('edTitle').textContent = `#${s.slot}`;
  $('edForm').innerHTML = `<label>Nome <input id="fName" value="${s.name}"></label><label>Descrição <input id="fDesc" value="${s.description}" style="width:90%"></label>
    <label>Categoria <input id="fCat" value="${s.category}"> Cor <input type="color" id="fCol" value="${s.color}"></label>
    <div class="knobs">${FIELDS.map(([k, l, lo, hi]) => `<div class="knob"><div>${l}${k === 'mod' ? ` <i class="muted">${modKind(s[k])}</i>` : ''}</div><input type="range" data-k="${k}" min="${lo}" max="${hi}" value="${s[k]}"><input type="number" data-k="${k}" min="${lo}" max="${hi}" value="${s[k]}"></div>`).join('')}</div>
    <label>Efeito reservado (não nativo) <select id="fRes"><option value="">— nenhum —</option>${Object.keys(NATIVE_EFFECTS).filter((k) => !NATIVE_EFFECTS[k].native).map((k) => `<option ${s.reservedEffect === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>`;
  const upd = (patch) => { store.updateSlot(profileId, selSlot, patch); renderSlots(); showWarn(); };
  $('fName').oninput = (e) => upd({ name: e.target.value }); $('fDesc').oninput = (e) => upd({ description: e.target.value });
  $('fCat').oninput = (e) => upd({ category: e.target.value }); $('fCol').oninput = (e) => upd({ color: e.target.value });
  $('fRes').onchange = (e) => upd({ reservedEffect: e.target.value || null });
  $('edForm').querySelectorAll('[data-k]').forEach((el) => (el.oninput = () => { const v = Math.max(+el.min, Math.min(+el.max, +el.value || 0)); upd({ [el.dataset.k]: v }); $('edForm').querySelectorAll(`[data-k="${el.dataset.k}"]`).forEach((x) => (x.value = v)); }));
  $('fxTable').innerHTML = `<table><tr><th>Efeito</th><th>Status</th></tr>${Object.keys(NATIVE_EFFECTS).map((k) => { const st = effectStatus(k); return `<tr><td>${k}</td><td class="${st.native ? '' : 'na'}">${st.label}</td></tr>`; }).join('')}</table><p class="muted">Alternativas para efeitos não nativos: ${ALTERNATIVES.join('; ')}.</p>`;
  showWarn();
}
const showWarn = () => { const s = store.get(profileId).slots[selSlot - 1]; $('edWarn').textContent = validateSlot(s).join(' | '); };
$('selProfile').onchange = (e) => { profileId = e.target.value; renderProfiles(); };
$('pNew').onclick = () => { const n = prompt('Nome do perfil'); if (n) { profileId = store.create(n).id; renderProfiles(); } };
$('pDup').onclick = () => { profileId = store.duplicate(profileId).id; renderProfiles(); };
$('pRen').onclick = () => { const n = prompt('Novo nome', store.get(profileId).name); if (n) { store.rename(profileId, n); renderProfiles(); } };
$('pUp').onclick = () => { store.move(profileId, -1); renderProfiles(); }; $('pDown').onclick = () => { store.move(profileId, 1); renderProfiles(); };
$('pDel').onclick = () => { if (store.profiles.length > 1 && confirm('Excluir perfil local?')) { store.remove(profileId); profileId = store.profiles[0].id; renderProfiles(); } };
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

// ---------- util ----------
function dl(name, data, type = 'application/json') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click(); }
$('logClear').onclick = () => { $('log').innerHTML = ''; logLines.length = 0; };
$('logExp').onclick = () => dl('cubebaby-log.txt', logLines.join('\n'), 'text/plain');
renderMode(); renderProfiles(); refreshGate(); log('info', 'Dashboard iniciado em modo somente leitura.');
