// Web MIDI (navegador Chromium/Edge, contexto seguro = localhost). Passivo por padrao.
import { classifyPort, authorizeSend, checkIdentity, hex, SIGNATURE } from './safety.js';
import { parseResponse, requestNameVersion, readMemory, writeMemory, eraseMemory, validateBank, irSlotAddr, MEM, LIVE, liveOff } from './protocol.js';
import { validateIrSector } from './ir.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class MidiLink {
  constructor(log) {
    this.log = log; this.access = null; this.input = null; this.output = null;
    this.readOnly = true; this.backupComplete = false; this.signatureSeen = false; this.lastBank = null; this.lastIr = null; this.readIr = null; this.irArmedSlot = null; this.captured = []; this.boardRevision = '';
  }
  async init() {
    if (!navigator.requestMIDIAccess) throw new Error('Web MIDI indisponível neste navegador (use Chrome/Edge em http://localhost)');
    this.access = await navigator.requestMIDIAccess({ sysex: true });
    this.access.onstatechange = (e) => this.log('info', `porta ${e.port.state}: ${e.port.name}`);
    return this.ports();
  }
  ports() {
    const ins = [...this.access.inputs.values()].map((p) => ({ dir: 'in', id: p.id, name: p.name, manuf: p.manufacturer, kind: classifyPort(p.name) }));
    const outs = [...this.access.outputs.values()].map((p) => ({ dir: 'out', id: p.id, name: p.name, manuf: p.manufacturer, kind: classifyPort(p.name) }));
    return [...ins, ...outs];
  }
  listen(inputId) {
    if (this.input) this.input.onmidimessage = null;
    this.input = this.access.inputs.get(inputId);
    this.input.onmidimessage = (m) => {
      this.captured.push({ t: Date.now(), dir: 'in', hex: hex(m.data) });
      this.log('rx', hex(m.data));
      if (m.data[0] === 0xf0 && this.waiter) { const w = this.waiter; this.waiter = null; w(m.data); }
    };
  }
  selectOutput(id) { this.output = this.access.outputs.get(id); }
  identity() {
    return checkIdentity({ midiName: this.input?.name || this.output?.name, usbVid: this.vid, usbPid: this.pid, signatureSeen: this.signatureSeen, boardRevision: this.boardRevision });
  }
  portMatches() { return SIGNATURE.test(this.input?.name || '') && SIGNATURE.test(this.output?.name || ''); }
  send(bytes, userConfirmed = false) {
    const auth = authorizeSend(bytes, { readOnly: this.readOnly, identity: this.identity(), backupComplete: this.backupComplete, signatureSeen: this.signatureSeen, irArmedSlot: this.irArmedSlot, userConfirmed, portMatches: this.portMatches() });
    if (!auth.allowed) { this.log('block', `ENVIO BLOQUEADO: ${auth.reason} [${hex(bytes)}]`); return false; }
    if (!this.output) { this.log('block', 'sem porta de saida selecionada'); return false; }
    this.output.send(bytes); this.captured.push({ t: Date.now(), dir: 'out', hex: hex(bytes) }); this.log('tx', hex(bytes)); return true;
  }
  // Uma pergunta por vez na porta: a pedaleira responde sem identificador, entao pedidos simultaneos trocavam as respostas
  // ("resposta inesperada: memory"). Fila simples: cada pedido espera o anterior terminar.
  request(bytes, confirmed = false, timeoutMs = 1500, expect = null) {
    const run = () => this._request(bytes, confirmed, timeoutMs, expect);
    const p = (this._q || Promise.resolve()).then(run, run);
    this._q = p.catch(() => {});
    return p;
  }
  // expect(r): descarta respostas atrasadas de um pedido anterior (ex.: leitura de outro endereco que chegou depois do timeout).
  _request(bytes, confirmed = false, timeoutMs = 1500, expect = null) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiter = null; reject(new Error('sem resposta (timeout)')); }, timeoutMs);
      const w = (d) => { const r = parseResponse(d); if (r.ok && expect && !expect(r)) { this.waiter = w; return; } clearTimeout(t); r.ok ? resolve(r) : reject(new Error('resposta invalida: ' + r.error)); };
      this.waiter = w;
      if (!this.send(bytes, confirmed)) { clearTimeout(t); this.waiter = null; reject(new Error('envio bloqueado')); }
    });
  }
  async readMem(memType, addr, len, confirmed) {
    const out = [];
    for (let o = 0; o < len; o += MEM.READ_CHUNK) {
      const n = Math.min(MEM.READ_CHUNK, len - o);
      // Leitura nao altera nada: uma resposta perdida no USB e repetida (ate 3 tentativas) em vez de abortar tudo.
      let r, err;
      for (let t = 0; t < 3; t++) {
        try {
          r = await this.request(readMemory(memType, addr + o, n), confirmed, 1500, (x) => x.kind !== 'memory' || x.addr === addr + o);
          if (r.kind === 'memory' && r.addr === addr + o && r.data.length === n) { err = null; break; }
          err = new Error(`leitura incompleta em 0x${(addr + o).toString(16)} (${r.data?.length}/${n})`);
        } catch (e) { err = e; if (/bloqueado/.test(e.message)) throw e; }
        await sleep(60 * (t + 1));
      }
      if (err) throw err;
      out.push(...r.data);
      await new Promise((res) => setTimeout(res, 10));
    }
    return Uint8Array.from(out);
  }
  // Estado ao vivo da pedaleira: {preset 0..2, mode 0=LIVE 1=PRESET}.
  async readLive(light = false) {
    if (!light || !this.signatureSeen) { const nv = await this.request(requestNameVersion(), true); this.signatureSeen = SIGNATURE.test(nv.name); }
    const r = await this.request(readMemory(LIVE.MEM, liveOff(LIVE.PRESET), 2), true);
    if (r.kind !== 'memory' || r.data.length !== 2) throw new Error('leitura do estado falhou');
    return { preset: r.data[0], mode: r.data[1] };
  }
  // Aciona na pedaleira: field 'preset' (0..2) ou 'mode' (0/1). Confere por leitura de volta.
  async setLive(field, value) {
    const nv = await this.request(requestNameVersion(), true); this.signatureSeen = SIGNATURE.test(nv.name); await sleep(80);
    const addr = liveOff(field === 'preset' ? LIVE.PRESET : LIVE.MODE);
    const ack = await this.request(writeMemory(LIVE.MEM, addr, [value]), true, 2500);
    if (ack.kind !== 'ack') throw new Error('resposta inesperada: ' + ack.kind);
    await sleep(300);
    const st = await this.readLive();
    if (st[field] !== value) throw new Error(`a pedaleira nao confirmou (${field}=${st[field]}, esperado ${value})`);
    return st;
  }
  // Escrita rapida de 1 byte (preset/modo) sem leitura de volta: usada pelo controle pelos pedais.
  async pokeLive(field, value) {
    const addr = liveOff(field === 'preset' ? LIVE.PRESET : LIVE.MODE);
    const ack = await this.request(writeMemory(LIVE.MEM, addr, [value]), true, 1500);
    if (ack.kind !== 'ack') throw new Error('resposta inesperada: ' + ack.kind);
  }
  // Banco em RAM sem leitura de volta (rapido; o loop confere o preset aplicado).
  async pokeRamBank(bank) {
    const ack = await this.request(writeMemory(MEM.PRESETS_TYPE, 0x80000000, Array.from(bank)), true, 1500);
    if (ack.kind !== 'ack') throw new Error('resposta inesperada: ' + ack.kind);
  }
  // Modo EDIT: copia os 13 bytes do preset p (0..2) do banco para a estrutura LIVE e entra em LIVE (0). Reversivel: voltar ao modo PRESET.
  // Preset aplicado agora (13 bytes, 0x80CA54): e o que o "segurar footswitch" da pedaleira salva no banco.
  async readApplied() { const d = await this.readMem(LIVE.MEM, liveOff(LIVE.APPLIED), 13, true); return Array.from(d); }
  async enterEdit(p) {
    const bank = await this.readMem(MEM.PRESETS_TYPE, 0, 48, true), src = Array.from(bank.slice(p * 16, p * 16 + 13));
    await this.request(requestNameVersion(), true); await sleep(80);
    const ack = await this.request(writeMemory(LIVE.MEM, liveOff(LIVE.STRUCT), src), true, 2500);
    if (ack.kind !== 'ack') throw new Error('resposta inesperada: ' + ack.kind);
    await sleep(200);
    const back = await this.readMem(LIVE.MEM, liveOff(LIVE.STRUCT), 13, true);
    if (src.some((b, i) => b !== back[i])) throw new Error('a estrutura LIVE nao confirmou a copia');
    return this.setLive('mode', 0);
  }
  // Banco A/B/C so na RAM (nao grava na flash). Confere por leitura de volta.
  async setRamBank(bank) {
    const data = Array.from(bank);
    const ack = await this.request(writeMemory(MEM.PRESETS_TYPE, 0x80000000, data), true, 2500);
    if (ack.kind !== 'ack') throw new Error('resposta inesperada: ' + ack.kind);
    await sleep(120);
    const back = await this.readMem(MEM.PRESETS_TYPE, 0, 48, true);
    if (data.some((b, i) => b !== back[i])) throw new Error('banco em RAM nao confirmou');
    return true;
  }
  // Estado cru dos 3 footswitches (6 bytes a partir de 0x80CB2A): B=[0,1] A=[2,3] C=[4,5]; par != 0 = pressionado.
  async readFs() {
    const d = await this.readMem(LIVE.MEM, liveOff(LIVE.FS), 6, true);
    return { B: !!(d[0] | d[1]), A: !!(d[2] | d[3]), C: !!(d[4] | d[5]) };
  }
  async readAll(confirmed, onProgress = () => {}) {
    const nv = await this.request(requestNameVersion(), confirmed);
    this.signatureSeen = SIGNATURE.test(nv.name);
    onProgress('nome/versao');
    const bank1 = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, confirmed);
    const bank2 = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, confirmed);
    if (bank1.some((b, i) => b !== bank2[i])) throw new Error('leituras do banco divergem (instavel); abortado');
    this.lastBank = bank1.slice();
    onProgress('presets');
    const ir = [];
    for (let k = 0; k < MEM.IR_COUNT; k++) { ir.push(await this.readMem(MEM.IR_TYPE, MEM.IR_ADDR + k * MEM.IR_SECTOR, MEM.IR_SECTOR, confirmed)); onProgress(`IR ${k + 1}/8`); }
    this.lastIr = ir.map((x) => x.slice()); this.readIr = ir.map((x) => x.slice());
    return { nameVersion: nv, bank: bank1, ir };
  }
  // Grava o banco A/B/C (48 B). Exige leitura previa, backup, confirmacao; confere por leitura de volta e reverte se divergir.
  async writeBank(bank, confirmed = false) {
    const next = Uint8Array.from(bank);
    const v = validateBank(next); if (!v.ok) throw new Error('banco invalido: ' + v.errors.join('; '));
    if (!this.lastBank) throw new Error('leia a pedaleira antes de gravar');
    const cur = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, true);
    if (cur.some((b, i) => b !== this.lastBank[i])) throw new Error('o banco mudou na pedaleira desde a leitura; leia de novo antes de gravar');
    const push = async (data) => {
      await this.request(requestNameVersion(), true); await sleep(80);
      const ack = await this.request(writeMemory(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, Array.from(data)), confirmed, 2500);
      if (ack.kind !== 'ack') throw new Error('resposta inesperada a escrita: ' + ack.kind);
      await sleep(250);
      const back = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, true);
      return { back, ok: back.every((b, i) => b === data[i]) };
    };
    const r = await push(next);
    if (r.ok) { const before = this.lastBank; this.lastBank = next.slice(); return { verified: true, before, after: r.back }; }
    this.log('block', 'leitura de volta divergiu; revertendo ao banco anterior');
    const rb = await push(this.lastBank);
    throw new Error(rb.ok ? 'gravacao nao conferiu; banco anterior restaurado e verificado' : 'ATENCAO: gravacao nao conferiu e a reversao tambem; restaure o backup salvo');
  }

  // Grava um IR (setor de 4096 B) num slot de ROM 0..7: erase -> 32 blocos de 128 B -> leitura de volta.
  // Exige slot armado, backup completo e confirmacao; reverte ao setor anterior se a leitura de volta divergir.
  async writeIrRom(slot, sector, confirmed = false) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= MEM.IR_COUNT) throw new Error('slot de IR invalido');
    const v = validateIrSector(sector); if (!v.ok) throw new Error('setor de IR invalido: ' + v.errors.join('; '));
    if (!this.lastIr?.[slot]) throw new Error('leia a pedaleira (com os 8 IRs) antes de gravar');
    const base = irSlotAddr(slot);
    const cur = await this.readMem(MEM.IR_TYPE, base, MEM.IR_SECTOR, true);
    if (cur.some((b, i) => b !== this.lastIr[slot][i])) throw new Error('o IR deste slot mudou na pedaleira desde a leitura; leia de novo');
    const push = async (data) => {
      await this.request(requestNameVersion(), true); await sleep(80);
      const e = await this.request(eraseMemory(MEM.IR_TYPE, base), confirmed, 5000);
      if (e.kind !== 'ack') throw new Error('resposta inesperada ao apagar: ' + e.kind);
      await sleep(250);
      for (let o = 0; o < MEM.IR_SECTOR; o += MEM.READ_CHUNK) {
        const a = await this.request(writeMemory(MEM.IR_TYPE, base + o, Array.from(data.subarray(o, o + MEM.READ_CHUNK))), confirmed, 2500);
        if (a.kind !== 'ack') throw new Error('resposta inesperada a escrita do bloco ' + o);
        await sleep(40);
      }
      await sleep(250);
      const back = await this.readMem(MEM.IR_TYPE, base, MEM.IR_SECTOR, true);
      return { back, ok: back.every((b, i) => b === data[i]) };
    };
    this.irArmedSlot = slot;
    try {
      const r = await push(Uint8Array.from(sector));
      if (r.ok) { this.lastIr[slot] = Uint8Array.from(sector); return { verified: true }; }
      this.log('block', 'leitura de volta do IR divergiu; revertendo ao setor anterior');
      const rb = await push(this.lastIr[slot]);
      throw new Error(rb.ok ? 'gravacao de IR nao conferiu; setor anterior restaurado e verificado' : 'ATENCAO: gravacao de IR nao conferiu e a reversao tambem; restaure o backup salvo');
    } finally { this.irArmedSlot = null; }
  }
}
