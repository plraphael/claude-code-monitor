# monitor

> **English summary.** `monitor` is a mod (plugin) for Claude Code on macOS and Linux, with experimental Windows support. It adds a band above the prompt and a `/monitor` panel that show Claude's usage (model, effort, rate limits, context, cost) and the machine's state (CPU, memory, swap, disks, network), plus an optional audio spectrum (`/monitor-audio`). It runs two small helper programs from the source in `helpers/` (Swift on macOS, Python on Linux, C# through PowerShell on Windows); no binaries ship in this repository. Audio is off by default. Its only network call goes to an undocumented Anthropic usage endpoint, made by Claude Code with the session's own credential. **The mod's interface text is in Portuguese**, and the rest of this README is too. Install: `/plugin install monitor --marketplace plraphael/claude-code-monitor`. License: MIT.

Um mod para o Claude Code que mostra, enquanto você conversa, quanto do Claude você está usando e como está o seu computador. Funciona no macOS e no Linux; no Windows é experimental.

Os textos da interface do mod estão em português.

## O que ele mostra

- **Uma faixa acima do prompt**, em todo chat: modelo e esforço, os limites de 5 horas e de 7 dias que a sua conta tiver (e o limite semanal do modelo em uso, quando existe), quanto do contexto está ocupado, o custo estimado da sessão, e do lado da máquina: CPU, memória e download.
- **Um painel**, aberto com `/monitor`, com tudo isso em mais detalhe:
  - **Uso do Claude:** modelo, esforço, cada limite com uma barra, o tempo decorrido da janela, uma projeção de onde o uso vai chegar no fim da janela e quanto falta para zerar; contexto; custo (uma estimativa local, não a fatura).
  - **Máquina:** CPU, memória, swap (no Windows, o arquivo de paginação) e discos.
  - **Áudio:** um espectro de 16 faixas do som que o computador está tocando, se você ligar.
  - **Rede:** download e upload.
- **`/monitor-audio`** liga ou desliga o espectro de áudio em todos os chats (aceita `on` ou `off`; sem nada, alterna).
- **Avisos de 90%:** uma notificação rápida quando a memória ou algum limite passa de 90%, uma vez a cada vez que passa.

## Requisitos

Em todos: o Claude Code. O mod foi testado na versão 2.1.358.

| Sistema | Precisa de | Situação |
| --- | --- | --- |
| **macOS** | Ferramentas de linha de comando do Xcode (`xcode-select --install`). O áudio exige o macOS 14.2 ou mais novo. | Usado de verdade, num Mac com Apple Silicon. |
| **Linux** | `python3`. Para o áudio, `parec` ou `pw-record`; se faltar, instale `pulseaudio-utils` (no Arch, `libpulse`). | Primeira versão: testada em contêineres (Ubuntu, Debian, Fedora e Alpine, ARM), com PipeWire e PulseAudio reais e uma placa de som virtual. Falta um desktop físico, um processador x86 e o WSL. |
| **Windows** | Windows 10 ou 11, com o Windows PowerShell 5.1 que já vem nele. Use o Windows Terminal. | **Experimental: nunca rodou num Windows de verdade**, só num emulador (Wine). Para ajudar a validar, siga [helpers/windows/VALIDAR.md](helpers/windows/VALIDAR.md). |

Se faltar algum requisito, o painel diz qual.

## Instalação

Num terminal, no prompt do Claude Code:

```
/plugin install monitor --marketplace plraphael/claude-code-monitor
```

Responda `y` para adicionar o marketplace e depois escolha o escopo (o escopo de usuário vem primeiro; Enter escolhe).

Pela linha de comando (shell):

```
claude plugin install monitor --marketplace plraphael/claude-code-monitor
```

No app desktop, onde `/plugin` não funciona: clique no **+** ao lado da caixa do prompt, depois em **Plugins**, **Add marketplace** com `plraphael/claude-code-monitor`, e então **Add plugin**.

O mod instalado pelo terminal no escopo de usuário também carrega nas sessões locais que o app desktop abre.

## Transparência: o que o mod faz no seu computador

**Roda dois programas pequenos**, um para ler a máquina e outro para o áudio. O código-fonte deles está em `helpers/`, e nenhum programa já compilado vem neste repositório: o que roda é o que você pode ler.

- **macOS:** dois arquivos Swift, compilados com o `swiftc` na primeira vez e guardados na pasta de dados do plugin. Se o código mudar numa atualização, compila de novo.
- **Linux:** dois scripts Python, executados direto do código-fonte. O áudio usa o `parec` ou o `pw-record` do próprio sistema.
- **Windows:** o PowerShell compila o código C# na memória a cada início e não guarda nenhum programa. O script é iniciado com `-ExecutionPolicy Bypass`, que vale só para ele; onde a política da empresa proíbe scripts, o mod não roda e avisa.

**O áudio vem desligado.** Ele só liga com `/monitor-audio`. Quando ligado:

- ouve só o que o computador está tocando, nunca o microfone: um "process tap" do Core Audio no macOS, o monitor da saída padrão do PulseAudio ou do PipeWire no Linux, e o loopback do WASAPI no Windows;
- o som é transformado, na hora e no próprio computador, em 16 números por quadro (a altura de cada barra). Nada é gravado em disco e nada é enviado para fora;
- no macOS, o aplicativo de terminal precisa da permissão de gravação de áudio do sistema (em Ajustes do Sistema > Privacidade e Segurança; em inglês, "Screen & System Audio Recording"). Sem ela, o macOS entrega só silêncio; o mod foi feito para avisar no painel depois de 20 segundos de silêncio total, mas esse caminho não foi testado de verdade;
- o macOS pode mostrar um indicador de gravação na barra de menus enquanto o espectro está ligado. No Linux, não se sabe se o ambiente gráfico mostra algum.

**Uma única chamada de rede.** A cada 5 minutos o mod consulta `https://api.anthropic.com/api/oauth/usage` para ler os limites por modelo. A chamada é feita pelo Claude Code com a credencial da sua própria sessão; o mod nunca vê nem lê o token. Esse endereço não é documentado pela Anthropic e pode mudar ou parar de funcionar. Se isso acontecer, o painel mostra o motivo e continua exibindo a última leitura boa. Os limites de 5 horas e 7 dias da faixa vêm, quando possível, da própria sessão, sem essa chamada.

## Quanto ele consome

Por chat aberto, medido num único Mac com Apple Silicon (o Linux, dentro de contêineres nele):

| | Sem áudio | Com áudio tocando |
| --- | --- | --- |
| **macOS** (mod inteiro) | 0,55% de um núcleo, 48 MB | 1,2% de um núcleo, 65 MB |
| **Linux** (só os leitores) | 0,03% de um núcleo, 11 MB | 3% a 9% de um núcleo, mais uns 20 MB |
| **Windows** | não medido | não medido |

No Windows, cada leitor é um processo do PowerShell: espere alguns segundos de partida e mais memória do que nos outros.

## Limitações conhecidas

- **Windows:** nada foi testado num Windows de verdade. Pendrives e unidades de rede não aparecem, e o Windows precisa estar em `C:\Windows`.
- **Linux:** os discos são os locais, sem snaps, partições de boot nem pastas de rede; pools ZFS fora da raiz não aparecem. Só contam as interfaces de rede com os nomes usuais (`en*`, `eth*`, `wl*`, `ww*`).
- **WSL:** os números são os da máquina virtual do WSL, não os do Windows. O espectro, se funcionar, mostra só o som dos programas Linux.
- As mensagens de erro dos leitores podem vir em inglês.
- Só aparecem os limites que a sua conta tem: num plano sem o limite de 5 horas, a faixa mostra só o de 7 dias. Antes da primeira resposta do modelo pode não aparecer nenhum.
- A janela do limite por modelo é suposta em 7 dias.
- O marcador de tempo decorrido e a projeção supõem que a janela começou exatamente 5 horas (ou 7 dias) antes do horário em que ela zera.
- Os avisos de 90% e o caminho de "permissão de áudio negada" não foram exercitados de verdade, só pensados no código.
- As cores foram pensadas para tema escuro.
- No app desktop e no VS Code, o mod só foi coberto pelos testes automatizados, não usado de fato.

## Como desligar ou desinstalar

- Desligar só o áudio: `/monitor-audio off`.
- Desativar o mod sem desinstalar: `/plugin disable monitor@claude-code-monitor` no prompt, ou `claude plugin disable monitor@claude-code-monitor` no shell. Para voltar: `enable` no lugar de `disable`.
- Desinstalar: `claude plugin uninstall monitor@claude-code-monitor`.

No macOS, os programas compilados ficam na pasta de dados do plugin, dentro de `~/.claude/plugins/data/`, numa subpasta do plugin, em `bin/`. A desinstalação apaga essa pasta, a menos que você use `--keep-data`. No Linux e no Windows não fica nenhum.

## Desenvolvimento

Com o repositório clonado:

```
claude plugin validate <pasta>
claude plugin test <pasta>
claude --plugin-dir <pasta>
```

`validate` confere o manifesto, o marketplace e o módulo de hooks; `test` roda os testes em `tests/`; `--plugin-dir` abre uma sessão com o mod carregado direto da pasta.

O que cada sistema roda está em `hooks/platform-<sistema>.ts`, e o que todo leitor precisa imprimir, em [helpers/README.md](helpers/README.md). Os leitores do Linux têm testes próprios: `python3 -B helpers/linux/test_helpers.py`.

Para checar os tipos com `tsc -p <pasta>`, carregue o mod uma vez antes (por exemplo com `--plugin-dir`): o Claude Code escreve os arquivos de tipos em `.claude-plugin/types/`, que o `tsconfig.json` usa e que não vão para o repositório.

## Licença

MIT. Veja [LICENSE](LICENSE).
