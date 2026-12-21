# monitor

> **English summary.** `monitor` is a mod (plugin) for Claude Code on macOS. It adds a band above the prompt and a `/monitor` panel that show Claude's usage (model, effort, rate limits, context, cost) and the Mac's state (CPU, memory, swap, disks, network), plus an optional audio spectrum (`/monitor-audio`). On first use it compiles two small Swift helpers from the source in `helpers/`; no binaries ship in this repository. Audio is off by default. Its only network call goes to an undocumented Anthropic usage endpoint, made by Claude Code with the session's own credential. **The mod's interface text is in Portuguese**, and the rest of this README is too. Install: `/plugin install monitor --marketplace plraphael/claude-code-monitor`. License: MIT.

Um mod para o Claude Code no macOS que mostra, enquanto você conversa, quanto do Claude você está usando e como está o seu Mac.

Os textos da interface do mod estão em português.

## O que ele mostra

- **Uma faixa acima do prompt**, em todo chat: modelo e esforço, limites de 5 horas e de 7 dias (e o limite semanal do modelo em uso, quando existe), quanto do contexto está ocupado, o custo estimado da sessão, e do lado do Mac: CPU, memória e download.
- **Um painel**, aberto com `/monitor`, com tudo isso em mais detalhe:
  - **Uso do Claude:** modelo, esforço, cada limite com uma barra, o tempo decorrido da janela, uma projeção de onde o uso vai chegar no fim da janela e quanto falta para zerar; contexto; custo (uma estimativa local, não a fatura).
  - **Máquina:** CPU, memória, swap e discos.
  - **Áudio:** um espectro de 16 faixas do som que o Mac está tocando, se você ligar.
  - **Rede:** download e upload.
- **`/monitor-audio`** liga ou desliga o espectro de áudio em todos os chats (aceita `on` ou `off`; sem nada, alterna).
- **Avisos de 90%:** uma notificação rápida quando a memória ou algum limite passa de 90%, uma vez a cada vez que passa.

## Requisitos

- **macOS.** O espectro de áudio exige o macOS 14.2 ou mais novo.
- **Ferramentas de linha de comando do Xcode**, para o compilador `swiftc`. Se não estiverem instaladas: `xcode-select --install`.
- **Claude Code.** O mod foi desenvolvido e testado na versão 2.1.353, num Mac com Apple Silicon.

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

## Transparência: o que o mod faz no seu Mac

**Compila dois programas na primeira vez.** Para ler os dados do Mac e o áudio, o mod usa dois programas pequenos em Swift, cujo código-fonte está em `helpers/` (`monitor-sys.swift` e `monitor-audio.swift`). Na primeira vez que o mod roda, ele compila esses arquivos com o `swiftc` e guarda os programas na pasta de dados do plugin. Nenhum programa já compilado vem neste repositório: o que roda é o que está no código-fonte que você pode ler. Se o código-fonte mudar (numa atualização), ele compila de novo.

**O áudio vem desligado.** Ele só liga com `/monitor-audio`. Quando ligado:

- usa um "process tap" do Core Audio, o recurso do macOS para um programa ouvir o som que o próprio Mac está tocando;
- o aplicativo de terminal precisa da permissão de gravação de áudio do sistema (em Ajustes do Sistema > Privacidade e Segurança; em inglês, "Screen & System Audio Recording"). Sem ela, o macOS entrega só silêncio; o mod foi feito para avisar no painel depois de 20 segundos de silêncio total, mas esse caminho não foi testado de verdade;
- o macOS pode mostrar um indicador de gravação na barra de menus enquanto o espectro está ligado;
- o som é transformado, na hora e no próprio Mac, em 16 números por quadro (a altura de cada barra). Nada é gravado em disco e nada é enviado para fora.

**Uma única chamada de rede.** A cada 5 minutos o mod consulta `https://api.anthropic.com/api/oauth/usage` para ler os limites por modelo. A chamada é feita pelo Claude Code com a credencial da sua própria sessão; o mod nunca vê nem lê o token. Esse endereço não é documentado pela Anthropic e pode mudar ou parar de funcionar. Se isso acontecer, o painel mostra o motivo e continua exibindo a última leitura boa. Os limites de 5 horas e 7 dias da faixa vêm, quando possível, da própria sessão, sem essa chamada.

## Quanto ele consome

Medido num único Mac, por chat aberto:

- sem áudio: cerca de 0,55% de um núcleo de CPU e 48 MB de memória;
- com o áudio ligado e algo tocando: cerca de 1,2% de um núcleo e 65 MB.

## Limitações conhecidas

- Só funciona no macOS.
- O limite de 5 horas não apareceu em sessões que ainda não tinham recebido nenhuma resposta do modelo. A causa não foi determinada; o painel avisa que os limites aparecem após a primeira resposta.
- A janela do limite por modelo é suposta em 7 dias.
- O marcador de tempo decorrido e a projeção supõem que a janela começou exatamente 5 horas (ou 7 dias) antes do horário em que ela zera.
- Os avisos de 90% e o caminho de "permissão de áudio negada" não foram exercitados de verdade, só pensados no código.
- As cores foram pensadas para tema escuro.
- No app desktop e no VS Code, o mod só foi coberto pelos testes automatizados, não usado de fato.

## Como desligar ou desinstalar

- Desligar só o áudio: `/monitor-audio off`.
- Desativar o mod sem desinstalar: `/plugin disable monitor@claude-code-monitor` no prompt, ou `claude plugin disable monitor@claude-code-monitor` no shell. Para voltar: `enable` no lugar de `disable`.
- Desinstalar: `claude plugin uninstall monitor@claude-code-monitor`.

Os programas compilados ficam na pasta de dados do plugin, dentro de `~/.claude/plugins/data/`, numa subpasta do plugin, em `bin/`. A desinstalação apaga essa pasta, a menos que você use `--keep-data`.

## Desenvolvimento

Com o repositório clonado:

```
claude plugin validate <pasta>
claude plugin test <pasta>
claude --plugin-dir <pasta>
```

`validate` confere o manifesto, o marketplace e o módulo de hooks; `test` roda os testes em `tests/`; `--plugin-dir` abre uma sessão com o mod carregado direto da pasta.

Para checar os tipos com `tsc -p <pasta>`, carregue o mod uma vez antes (por exemplo com `--plugin-dir`): o Claude Code escreve os arquivos de tipos em `.claude-plugin/types/`, que o `tsconfig.json` usa e que não vão para o repositório.

## Licença

MIT. Veja [LICENSE](LICENSE).
