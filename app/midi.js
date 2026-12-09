// Web MIDI (navegador Chromium/Edge, contexto seguro = localhost). Passivo por padrao.
import { classifyPort, authorizeSend, checkIdentity, hex, SIGNATURE } from './safety.js';
import { parseResponse, requestNameVersion, readMemory, MEM } from './protocol.js';

export class MidiLink {
  constructor(log) {
    this.log = log; this.access = null; this.input = null; this.output = null;
    this.readOnly = true; this.backupComplete = false; this.captured = []; this.boardRevision = '';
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
    const auth = authorizeSend(bytes, { readOnly: this.readOnly, identity: this.identity(), backupComplete: this.backupComplete, userConfirmed, portMatches: this.portMatches() });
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
    onProgress('nome/versao');
    const bank1 = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, confirmed);
    const bank2 = await this.readMem(MEM.PRESETS_TYPE, MEM.PRESETS_ADDR, MEM.PRESETS_LEN, confirmed);
    if (bank1.some((b, i) => b !== bank2[i])) throw new Error('leituras do banco divergem (instavel); abortado');
    onProgress('presets');
    const ir = [];
    for (let k = 0; k < MEM.IR_COUNT; k++) { ir.push(await this.readMem(MEM.IR_TYPE, MEM.IR_ADDR + k * MEM.IR_SECTOR, MEM.IR_SECTOR, confirmed)); onProgress(`IR ${k + 1}/8`); }
    return { nameVersion: nv, bank: bank1, ir };
  }
}
