// Web MIDI (navegador Chromium/Edge, contexto seguro = localhost). Passivo por padrao.
import { classifyPort, authorizeSend, checkIdentity, hex } from './safety.js';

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
    };
  }
  selectOutput(id) { this.output = this.access.outputs.get(id); }
  identity() {
    return checkIdentity({ midiName: this.input?.name || this.output?.name, usbVid: this.vid, usbPid: this.pid, signatureSeen: this.signatureSeen, boardRevision: this.boardRevision });
  }
  send(bytes, userConfirmed = false) {
    const auth = authorizeSend(bytes, { readOnly: this.readOnly, identity: this.identity(), backupComplete: this.backupComplete, userConfirmed });
    if (!auth.allowed) { this.log('block', `ENVIO BLOQUEADO: ${auth.reason} [${hex(bytes)}]`); return false; }
    this.output.send(bytes); this.captured.push({ t: Date.now(), dir: 'out', hex: hex(bytes) }); this.log('tx', hex(bytes)); return true;
  }
}
