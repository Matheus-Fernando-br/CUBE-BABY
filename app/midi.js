// Web MIDI (navegador Chromium/Edge, contexto seguro = localhost). Passivo por padrao.
import { classifyPort, authorizeSend, checkIdentity, hex, SIGNATURE } from './safety.js';
import { parseResponse, requestNameVersion, readMemory, writeMemory, validateBank, MEM } from './protocol.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class MidiLink {
  constructor(log) {
    this.log = log; this.access = null; this.input = null; this.output = null;
    this.readOnly = true; this.backupComplete = false; this.signatureSeen = false; this.lastBank = null; this.captured = []; this.boardRevision = '';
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
    const auth = authorizeSend(bytes, { readOnly: this.readOnly, identity: this.identity(), backupComplete: this.backupComplete, signatureSeen: this.signatureSeen, userConfirmed, portMatches: this.portMatches() });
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
}
