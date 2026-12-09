# Cube Baby MB V13 — Relatório de viabilidade

Base: *Dossiê Técnico Completo (ENG-MVAVE-CB-MBV13-2026)* + verificação no computador em 09/12/2026.
Convenção: **CONFIRMADO** (dossiê cita fonte/FCC/projetos comunitários) · **PROVÁVEL** · **NÃO IDENTIFICADO** · **INVIÁVEL sem firmware**. O que não foi validado no *seu* hardware é tratado como hipótese.

## 0. Situação real desta execução

| Item | Resultado |
|---|---|
| Pedaleira detectada no Windows | **NÃO.** `tools/diagnose.ps1` (somente leitura) não achou dispositivo USB com nome/ID Cube/CUVAVE/M-VAVE/SINCO, nem porta de áudio/MIDI USB. O único dispositivo "VID_2A7A&PID_9597" é um **teclado HID**, não a pedaleira. |
| Provável causa | chave POWER desligada, cabo só-carga, ou cabo na porta PHONE (segunda Micro-USB) em vez da principal. |
| Repositório "cube baby" | **Não encontrado** em C:\ nem E:\, e `gh`/GitHub não autenticados. Projeto criado em `Documents\cube-baby` (git init, sem remote). Falta a URL do repo. |
| Leitura/escrita SysEx | **Nada foi enviado ao dispositivo.** Os bytes SysEx não constam no dossiê; foram portados do projeto público de terceiros `pferreir/cuvave-midi` (ver §11). Só leitura é permitida em código; escrita travada (`app/safety.js`). |

## 1. Nível realmente implementado

**Nível A (host-managed), parcial:** dashboard local, 9 slots em perfis no computador, máquina de estados, validação/conversão de IR, backup versionado, log, travas de segurança.
**Não implementado:** leitura/escrita real de presets/IRs (depende de capturar o protocolo), Nível B e C (sem evidência de bootloader/SoC/mapa).

## 2. Recursos: confirmado / provável / não identificado / inviável

| Recurso | Status |
|---|---|
| Cadeia fixa Tuner→Amp→Mod→Delay→Reverb→IR; 9 preamps; Chorus/Phaser (MOD 0–6 / 7–8 off / 9–15); Delay TIME/FB/MIX; Reverb único; 8 IR + bypass; afinador cromático | CONFIRMADO (dossiê) |
| USB Audio 48 kHz/24 bit + USB-MIDI/SysEx; assinatura `SINCO-CubeBaby` | CONFIRMADO (projetos cuvave-midi/CubeControl) — a validar na sua unidade |
| Banco de presets 48 B (3×16 B, base 0, tipo 5); buffer LIVE 16 B; IR = 8 setores de 4 KiB | CONFIRMADO no dossiê; **bytes/cabeçalhos/checksum NÃO IDENTIFICADOS** |
| Formato interno de IR (≈1024 amostras, 24 bit) | PROVÁVEL |
| Bluetooth Classic BR/EDR A2DP, sem BLE-MIDI, edição só por USB | CONFIRMADO |
| Diferença MB V09 × V13 no protocolo | NÃO IDENTIFICADO |
| SoC / part number / mapa de periféricos / ferramenta de gravação | NÃO IDENTIFICADO |
| Bootloader C+Power | CONFIRMADO como procedimento comunitário; compatibilidade de firmware NÃO comprovada |
| Oitavador, wah, compressor, gate, flanger, tremolo, fuzz dedicado | **Não nativos** (marcados no dashboard) |
| 9 presets internos completos | **INVIÁVEL sem firmware** (48 B = 3 presets) |
| Footswitch com duplo toque/longo (slots 4–9) e A+B = trocar modo **na própria pedaleira** | **INVIÁVEL sem firmware**; no Nível A só existe no computador (simulador/controlador MIDI externo) |
| Edição por Bluetooth / app móvel por BT | INVIÁVEL (sem canal de dados); Android via USB OTG = hipótese |

## 3. Arquitetura

```mermaid
flowchart LR
  subgraph PC[Computador - tudo local]
    UI[Dashboard app/ index.html+app.js] --> FSM[fsm.js máquina de estados]
    UI --> ST[store.js perfis 9 slots localStorage]
    UI --> IR[ir.js WAV→setor 4 KiB]
    UI --> BK[backup.js JSON+SHA-256]
    UI --> SAF[safety.js allowlist/identidade/backup/confirmação]
    SAF --> MIDI[midi.js Web MIDI sysex]
    SRV[serve.mjs 127.0.0.1] -.serve.-> UI
  end
  MIDI <-->|USB-MIDI porta PC| PED[(Cube Baby MB V13)]
  PED -.-|opcional futuro, só após prova + recovery| FW[Camada de firmware]
  DIAG[tools/diagnose.ps1 somente leitura] --> PED
```

## 4. Máquina de estados dos footswitches (implementada em `app/fsm.js`, 10 testes)

- Entrada: press/release com timestamp; `tick()` resolve temporizadores. Tempos configuráveis: debounce 25 ms, duplo toque 280 ms, longo 700 ms, janela de combo 90 ms.
- **ORIGINAL:** toque = preset A/B/C; longo = salvar; duplo toque ignorado (não existe de fábrica); A+B longo → MODIFICADO; B+C longo → afinador.
- **MODIFICADO:** toque A/B/C = slots 1/2/3; duplo = 4/5/6; longo = 7/8/9; A+B longo → ORIGINAL; B+C longo → afinador (silencia).
- **Conflitos tratados:** combos cancelam gestos individuais (nenhum slot dispara em A+B/B+C); o toque simples só é confirmado após a janela de duplo toque (latência = 280 ms, configurável); A+B **não** liga/desliga Bluetooth; durante o afinador só o toque simples sai dele.
- **Conflito aberto:** na pedaleira real, A+B curto = EDIT/PRESET e B+C curto = LIVE/PRESET (dossiê). No MODIFICADO host-managed esses curtos ficam livres/emitem evento; o comportamento real só muda com firmware.

## 5. Backup e restauração

1. Formato `cubebaby-backup` v1: JSON com banco 48 B, 8×4096 B (base64), log SysEx, dispositivo, diagnóstico, **SHA-256**.
2. Backup só é "completo" com 48 B + 8 setores; incompleto é salvo como parcial e **nunca** habilita escrita.
3. Antes de qualquer escrita: identidade (assinatura+VID/PID+MB V13) → backup completo verificado → confirmação explícita → comando na allowlist → leitura de volta e comparação.
4. Restauração: reescrever banco+IR do backup e comparar com leitura; hoje **bloqueada** (protocolo não validado). Rede de segurança adicional: firmware nunca é tocado.
5. Pasta `backups/` é ignorada pelo git (dados do seu aparelho).

## 6. Protocolo de testes sem escrita destrutiva

1. `npm run diagnose` → relatório JSON (VID/PID, nomes, classes).
2. Dashboard em modo somente leitura: *Detectar portas MIDI*, confirmar nome `SINCO-CubeBaby`, porta PC ≠ PHONE.
3. **Captura passiva:** abrir o CubeSuite oficial (ou a ferramenta comunitária) e *apenas ler*; salvar o log (Exportar log) com o tráfego — fonte dos comandos de leitura/checksum.
4. Repetir a leitura 3× e comparar (determinismo).
5. Mudança mínima reversível feita **no CubeSuite** (1 knob de 1 passo), nova leitura, diff do log; desfazer e confirmar volta ao backup.
6. Só então preencher `VALIDATED_READ_COMMANDS` e discutir destravar escrita (`WRITE_UNLOCKED`).

## 7. Dados que preciso da sua unidade

- Pedaleira ligada (POWER) na Micro-USB **principal** com cabo de dados; rodar `npm run diagnose` de novo.
- VID/PID reais, nomes das portas MIDI (entrada/saída), descritores (`lsusb -v`/USBTreeView).
- Captura do tráfego do CubeSuite (leitura dos 3 presets e dos 8 IRs) e uma escrita mínima reversível.
- Versão do firmware/CubeSuite; confirmação de que a placa é MB V13 e do pacote de firmware (A/B/C) instalado.
- Foto legível do SoC (para Nível C) — só leitura visual; **sem** abrir/soldar nada.

## 8. Riscos

| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| SysEx errado corrompe presets/IR | média | alto | backup obrigatório, allowlist vazia até provar, read-back |
| Firmware de outro modelo / bootloader sem recovery | média | **crítico** | firmware fora do escopo; sem DFU sem recovery comprovado |
| Expectativa de footswitch avançado na pedaleira | alta | médio | documentado como inviável sem firmware; simulador + controlador externo |
| Dupla simulação de gabinete (IR + ampli) | alta | baixo | aviso no editor/IR |
| Salto de volume ao aplicar preset | média | baixo | `volume = null` por padrão |
| Web MIDI só em Chrome/Edge | certa | baixo | documentado; ver camada desktop abaixo |
| Escala 0–15 dos knobs é hipótese | alta | médio | validar na leitura real |

Camada desktop (Tauri/Electron) **não** foi construída: Web MIDI em localhost serve para a fase de leitura; só será necessária se o Windows exigir acesso USB bruto, o que não está provado.

## 9. Proposta de interface

Cabeçalho com selo **ORIGINAL** (cinza) / **MODIFICADO** (laranja com brilho), estado da conexão e chave "somente leitura". Seis painéis: conexão (+ botões Ler/Aplicar/Salvar backup/Restaurar/Voltar ao original), modo e footswitches (simulador A/B/C, tempos, Bluetooth), perfis (9 slots em grade 3×3 com gesto de cada um), editor (controles numéricos + sliders, tabela de efeitos nativos × não nativos com alternativas), importador de IR e log hex. Implementada em `app/`. LEDs: indicação no modo MODIFICADO na pedaleira é **inviável sem firmware**; a indicação existe no dashboard.

## 10. Critérios de aceitação — estado

| Critério | Estado |
|---|---|
| ORIGINAL continua funcionando | ✔ (nada gravado) |
| Voltar ao original por backup | ✘ pendente de protocolo |
| B+C afinador nos dois modos | ✔ no FSM (simulado) |
| A+B alterna sem mexer em Bluetooth | ✔ no FSM (simulado) |
| Reconhecer a unidade por USB | ✘ **unidade não detectada** |
| Porta PC ≠ PHONE | ◐ dica/classificação por nome; falta dado real |
| Ler/editar/restaurar 3 presets e 8 IRs | ✘ pendente |
| 9 slots organizados/recuperados localmente | ✔ |
| Indicação visual do modo | ✔ dashboard |
| Limitações documentadas | ✔ este arquivo |
| Nenhum firmware gravado | ✔ |

## 11. Validação (2ª rodada) e protocolo encontrado

**Fonte pública verificada:** [pferreir/cuvave-midi](https://github.com/pferreir/cuvave-midi) (Rust, "Parsing of SysEx messages used by the Cuvave Cube Baby"). Os projetos "CubeControl/ToneHub" citados no dossiê **não foram encontrados** na busca; trate essa citação do dossiê como não verificada.

| Item do protocolo (do cuvave-midi) | Status |
|---|---|
| Envelope `F0 · encode7(00 59 · tipo · len24 LE · conteúdo · ~soma(conteúdo)) · F7` | portado e **testado contra os vetores do próprio projeto** (encode/decode/Init) |
| `0x11` nome/versão · `0x23` ler memória `[tipo, addr u32 LE, len u24 LE]` · `0x22` escrever · `0x21` apagar | portado; leitura habilitada, escrita/apagar **bloqueados** |
| Presets: tipo 5, endereço 0, 3 × 16 B (A=+0x00, B=+0x10, C=+0x20); campos `type, gain, tone, reverb, fb, volume, time, mix, mod, cab, IR-sec, delay-sec, tone-sec` | portado como **hipótese** (README do projeto indica 0x2C de config; dossiê diz 48 B) |
| IR em Flash: tipo 0, 0x69000–0x71000 (8 × 4 KiB); leitura em blocos de 128 B | portado como **hipótese** |
| Revisão MB V13 | **não validada** (o projeto não diz qual placa usou) |

Isso corrige a avaliação anterior: o protocolo **não** é totalmente desconhecido. Continua não validado na sua unidade; por isso a escrita permanece travada.

**Testes (21 passando):** FSM, segurança, IR, perfis, backup, codec SysEx com vetores de referência, e um **dispositivo simulado** que valida a leitura completa (nome + 48 B lido 2× + 8 × 4096 B), abort por timeout, bloqueio de porta desconhecida e bloqueio de qualquer escrita. Interface testada no navegador: A+B longo → MODIFICADO; toque/duplo/longo → slots; B+C longo → afinador; sem erros no console. **Não testado:** Web MIDI com hardware real.

### O que funciona hoje × o que não
| Pedido | Estado |
|---|---|
| Gerenciar o modo MODIFICADO (9 slots, nomes, parâmetros, IR) | **Sim, no computador** (perfis locais, exportar/importar) |
| ORIGINAL preservado | **Sim** (nada é gravado; firmware intocado) |
| Ler os 3 presets e 8 IRs e gerar backup | **Implementado, aguardando hardware** (botão *Ler da pedaleira*, só leitura) |
| Aplicar um slot MODIFICADO na pedaleira | **Não** (escrita travada). Caminho provável: gravar os parâmetros na RAM (tipo 5, 0x80000000) — a validar |
| A+B na pedaleira alterna ORIGINAL/MODIFICADO e Bluetooth sempre ligado | **Não**: A+B longo = Bluetooth é lógica do firmware; hoje só no simulador. Exige firmware (Nível B/C, sem comprovação) |
| Footswitch com toque duplo/longo → 9 slots **na pedaleira** | **Não** sem firmware; só no simulador |
| Oitavador, wah-wah, compressor, flanger etc. | **Não existem no DSP.** Reservar/documentar; wah/octaver reais = pedal externo antes do IN ou processamento no PC (áudio separado) |
| O que você *pode* variar | Preamp (9), Gain, Tone, Chorus/Phaser (MOD), Delay (TIME/FB/MIX), Reverb, IR (8 slots), seções A/B/C |


## 12. Validação em hardware (2026-12-09)

- Pedaleira real (USB VID_301A PID_5555, portas `USB-Midi`, identidade `SINCO-CubeBaby`): identidade `0x11`, banco A/B/C (48 B, lido 2x idêntico) e 8 setores de IR lidos; CubeSuite V2.8.10 oficial também conectou. Falhas anteriores eram de enumeração USB, não do protocolo.
- Escrita do banco (`0x22`, memória 5, endereço 0, 48 B, precedida de `0x11`): ACK `00 32 01 08 00 00 00 00 7f 01` e leitura de volta idêntica; alterar `C.feedback` 25→26 e restaurar funcionou, banco final idêntico ao backup. Não usa erase.
- Região LIVE em RAM (memória 5 @ `0x80000000`) lê sempre zero nesta unidade (mesmo em modo LIVE); escritas live **não** testadas.
- Liberado no dashboard: somente a escrita do banco de 48 B (com backup, confirmação, leitura de volta e reversão). Continuam bloqueados: erase, IR, firmware, qualquer outro endereço.
- Continua inviável sem firmware: 9 presets internos, remapear A+B/B+C, efeitos inexistentes (oitavador, wah).
