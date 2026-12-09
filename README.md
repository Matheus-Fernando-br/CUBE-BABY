# Cube Baby MB V13 — Dashboard local seguro

Ferramenta local para estudar e organizar a CUVAVE/M-VAVE Cube Baby (MB V13) sem tocar no firmware. Leia primeiro: [docs/relatorio-viabilidade.md](docs/relatorio-viabilidade.md).

**Estado honesto:** Nível A (host-managed). Validado na unidade real (2026-12-09): *leitura* SysEx (identidade, banco A/B/C, 8 IRs) e *gravação do banco de presets A/B/C* (48 B, com ACK e leitura de volta). Erase, IR, firmware e demais escritas seguem bloqueados. `app/protocol.js` é porta de [pferreir/cuvave-midi](https://github.com/pferreir/cuvave-midi) (ver a licença do original no repositório).

## Instalação e uso
Requisitos: Node 20+ e Chrome/Edge (Web MIDI).
```powershell
npm test          # 28 testes (FSM, segurança, IR, perfis, backup, codec SysEx, dispositivo simulado)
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
A gravação do banco exige: leitura prévia, **Salvar backup** (JSON com SHA-256), desmarcar *Somente leitura* e confirmar a lista de mudanças. Depois lê de volta e reverte sozinho se divergir. *Restaurar backup* grava de volta o banco do JSON (mesmas regras). Backups ficam em `backups/` (ignorado pelo git). Feche o CubeSuite antes de usar o dashboard.

## Estrutura
`app/` dashboard (fsm, safety, midi, backup, ir, store, model) · `tools/diagnose.ps1` · `tests/` · `docs/` · `backups/` (ignorado pelo git).

## Modo MODIFICADO (nível A)

- Perfil de **9 slots = 3 páginas de 3**: toque = slots 1–3, duplo = 4–6, longo = 7–9 (gestos só no simulador do dashboard; a pedaleira não envia seus toques ao PC).
- *Carregar página* grava 3 slots no banco A/B/C (escalas nativas, volume e seções preservados do banco original) com confirmação e leitura de volta. Os pedais físicos A/B/C escolhem entre os 3 carregados.
- O **banco original** é guardado no navegador na primeira leitura; *Original* (ou A+B longo no simulador) regrava esse banco. Faça sempre *Salvar backup* também.
- Cada troca de página grava na flash: use *Aplicar ao trocar de página* com moderação.

## IR

- Formato do setor **validado nos 8 setores reais**: 4096 B = marca `1` + nível float32 + 512 amostras float32 + zeros. `app/ir.js` reconstrói os 8 setores do backup byte a byte.
- *Gravar IR na pedaleira* (aba IR): apaga o setor (`0x21`), grava 32 blocos de 128 B e confere por leitura de volta; se divergir, restaura o IR anterior. Só com slot explícito, backup completo e confirmação. Testado na unidade real em 2026-12-09 (Cab 8).
- `tools/ir-library.mjs` valida WAVs de `ir-library/<pacote>/` (pasta fora do git por licença). Atenção: o conversor usa só os primeiros 512 amostras (~10,7 ms).
