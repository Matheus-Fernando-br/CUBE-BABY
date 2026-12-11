# Cube Baby MB V13 — Entrega (11/12/2026)

## O que está pronto

O site lê a pedaleira pelo USB e grava os presets **na memória permanente**, com backup e releitura.

Isso é feito pelo protocolo original da pedaleira, o mesmo que o CubeSuite usa. **O firmware não foi alterado.**

O que fica gravado continua lá depois de tirar o USB e de desligar a pedaleira.

| Onde | O que grava na pedaleira (permanente) |
|---|---|
| **Original › Pedaleira** | Os 3 presets A/B/C campo a campo: tipo, ganho, tom, reverb, delay, volume, modulação, gabinete. |
| **Modificado › Editor de slots › Gravar na pedaleira** | Você escolhe um efeito da sua biblioteca para cada pedal (A, B, C) e grava. |
| **IR › Gabinetes** | Troca o IR de um dos 8 gabinetes. Apaga e regrava o setor de 4 KB, com releitura e reversão automática. |

### Limite do hardware (honesto)

Sem computador, a pedaleira só tem os 3 presets dela.

Os 12 gestos do modo Modificado só existem com o site conectado lendo os pedais:
- toque, duplo e longo;
- 2 páginas;
- tap tempo no C.

Levar os gestos para dentro da pedaleira exigiria **reescrever o firmware**. Ficou fora desta entrega porque punha o aparelho em risco sem necessidade:
- não há recuperação de fábrica comprovada;
- a ferramenta de gravação do chip (Smartlink) não é oficial.

Toda a base para isso está documentada mais abaixo.

## Manual curto

1. Ligue a pedaleira no USB, com a chave POWER ligada e um cabo de dados. Abra o site no **Chrome ou Edge**, em https://cube-baby.onrender.com ou http://localhost:5173 (`npm start`). Use **uma aba só** e deixe o CubeSuite fechado.
2. **Configuração › Conexão:** clique em **Detectar portas MIDI** e depois em **Ler da pedaleira**. O site lê o banco 2 vezes e os 8 IRs.
3. Clique em **Salvar backup**. Guarde o arquivo `.json`: é a sua volta ao estado anterior.
4. Edite:
   - **Modo Original › Pedaleira:** mude os valores de A/B/C e clique em **Gravar na pedaleira**.
   - **Modo Modificado › Editor de slots:**
     1. Monte os efeitos.
     2. No cartão **Gravar na pedaleira**, escolha o efeito dos pedais A, B e C.
     3. Clique em **Gravar A/B/C na pedaleira**.
5. Confirme. O site grava, relê e compara. Se a releitura não bater, ele volta o banco anterior sozinho.
6. Tire o USB. A pedaleira toca o que foi gravado: pise em A, B ou C. Desligar e ligar não apaga nada.
7. Para mudar de novo, repita a partir do passo 1. Cada gravação substitui só o que você mudou. O resto continua igual.
8. **Voltar ao que era antes:** na Conexão, use **Restaurar** com o arquivo de backup.

## Relatório de testes

### Automatizados

Comando: `npm test`, com **57 aprovados e 0 falhas**.

Inclui 2 testes novos do banco permanente:
- um efeito por pedal;
- recusa de escolha inválida, de slot vazio e de banco original ausente.

### Na pedaleira real (SINCO-CubeBaby, USB 301A:5555), executados nesta sessão

| Teste | Resultado | Evidência |
|---|---|---|
| Reconhecimento | ✅ | Porta "USB-Midi" e identidade "SINCO-CubeBaby". |
| Leitura do banco e dos 8 IRs | ✅ | O banco foi lido 2× com resultado igual. Respostas USB perdidas são repetidas automaticamente (correção feita hoje). |
| Backup antes de gravar | ✅ | `backups/cubebaby-backup-1796998924885.json`: completo, banco original e 8 IRs. |
| Gravação A/B/C pelo Modificado | ✅ | A = Jazz limpo, B = Blues clean, C = Overdrive. Releitura igual. |
| **Está na flash, não só na RAM** | ✅ | Lido direto da flash, setor 0x72000. O firmware guarda o banco num histórico de registros de 64 B: 48 B do banco, 12 B `ff` e a marca `78 56 34 12`. O registro novo apareceu em 0x72440. |
| Nova alteração sem perder as anteriores | ✅ | Mudei só o C (Distorção). O novo registro em 0x72480 tem A e B idênticos ao anterior e C novo. |
| Original preservado | ✅ | O registro anterior aos testes continua em 0x72400 e também está no backup. |
| Funcionamento sem USB | ⏳ **pendente (físico)** | Tire o USB e pise em A, B e C. |
| Persistência após desligar | ⏳ **pendente (físico)** | Desligue, ligue e depois "Ler da pedaleira". O esperado é A = Jazz limpo, B = Blues clean, C = Distorção. |
| Gravação de IR na flash | ⏳ não exercitada hoje | Código com apagar, gravar, reler e reverter. Os 8 IRs originais estão no backup. |

Estado em que a pedaleira ficou: **A = Jazz limpo, B = Blues clean, C = Distorção**. O banco original está no backup e no histórico da flash.

## Backups e firmware

Os arquivos estão em `backups/`, fora do GitHub:

| Arquivo | Conteúdo |
|---|---|
| `cubebaby-backup-original-20261209.json` | Primeiro backup (banco e IRs) |
| `cubebaby-backup-1796998924885.json` | Backup de hoje, antes das gravações |
| `firmware/cubebaby-codigo-C00000-2026-12-11.bin` | Programa da pedaleira lido dela. SHA-256 bb95fe9b…ce6f |
| `firmware/cubebaby-firmware-2026-12-11-13-19-53.bin` | Área de dados (memória 0) |
| `firmware/cubebaby-restauracao-pedaleira-2026-12-11.up` | Arquivo de atualização montado com o programa da própria pedaleira. Todos os CRCs conferem (`node tools/fw-up.mjs verify …`) |

Sobre o firmware:
- **Firmware final:** não foi necessário modificar. O original segue intacto na pedaleira.
- **Recuperação de baixo nível**, caso um dia seja preciso: ligar segurando o C abre o bootloader do chip Smartlink (USB 301A:2800, "SMTLINK DEVICE"). Ele é suportado pela ferramenta aberta `smartlink_flash`.
