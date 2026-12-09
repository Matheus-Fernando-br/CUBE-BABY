// Web MIDI (navegador Chromium/Edge, contexto seguro = localhost). Passivo por padrao.
import { classifyPort, authorizeSend, checkIdentity, hex, SIGNATURE } from './safety.js';
import { parseResponse, requestNameVersion, readMemory, writeMemory, eraseMemory, validateBank, irSlotAddr, MEM } from './protocol.js';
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
  request(bytes, confirmed = false, timeoutMs = 1500) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiter = null; reject(new Error('sem resposta (timeout)')); }, timeoutMs);
      this.waiter = (d) => { clearTimeout(t); const r = parseResponse(d); r.ok ? resolve(r) : reject(new Error('resposta invalida: ' + r.error)); };
      if (!this.send(bytes, confirmed)) { clearTimeout(t); this.waiter = null; reject(new Error('envio bloqueado')); }
    });
  }
  async readMem(memType, addr, len, confirmed) {
    const out = [];
    for (let o = 0; o < len; o += MEM.READ_CHUNK) {
      const n = Math.min(MEM.READ_CHUNK, len - o);
      const r = await this.request(readMemory(memType, addr + o, n), confirmed);
      if (r.kind !== 'memory' || r.data.length !== n) throw new Error(`leitura incompleta em 0x${(addr + o).toString(16)} (${r.data?.length}/${n})`);
      out.push(...r.data);
      await new Promise((res) => setTimeout(res, 10));
    }
    return Uint8Array.from(out);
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
