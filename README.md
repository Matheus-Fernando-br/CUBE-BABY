# Cube Baby MB V13 — Dashboard local seguro

Ferramenta local para estudar e organizar a CUVAVE/M-VAVE Cube Baby (MB V13) sem tocar no firmware. Leia primeiro: [docs/relatorio-viabilidade.md](docs/relatorio-viabilidade.md).

**Estado honesto:** Nível A (host-managed). *Leitura* SysEx implementada (protocolo de terceiros, não validado na sua unidade); *escrita* travada. `app/protocol.js` é porta de [pferreir/cuvave-midi](https://github.com/pferreir/cuvave-midi) (ver a licença do original no repositório).

## Instalação e uso
Requisitos: Node 20+ e Chrome/Edge (Web MIDI).
```powershell
npm test          # 21 testes (FSM, segurança, IR, perfis, backup, codec SysEx, dispositivo simulado)
npm start         # http://localhost:5173
npm run diagnose  # relatório somente leitura em backups/diagnostics/
```
1. Ligue a pedaleira (POWER) na **Micro-USB principal** com cabo de dados (não a porta PHONE).
2. `npm run diagnose`; depois abra o dashboard e clique *Detectar portas MIDI*.
3. Mantenha "Somente leitura" ligado. Exporte o log e o backup parcial para análise.

## Diagnóstico
- Veredito `NAO_ENCONTRADA`: verifique POWER, cabo com dados, porta correta; reconecte.
- Nunca use C+Power (recovery) nem firmware de outros modelos (AC/Bass/Tank-G).

## Restauração
Hoje nada é gravado, então não há o que restaurar. Quando a escrita for validada, a restauração usará o `backup` JSON (SHA-256) com read-back; o botão *Restaurar* permanece bloqueado até lá.

## Estrutura
`app/` dashboard (fsm, safety, midi, backup, ir, store, model) · `tools/diagnose.ps1` · `tests/` · `docs/` · `backups/` (ignorado pelo git).
