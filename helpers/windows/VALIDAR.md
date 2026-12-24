# Validar num Windows de verdade

Num PowerShell, na pasta do repositório clonado (nada a instalar). Se algo falhar, mande a mensagem inteira.

1. **Máquina:** `powershell -ExecutionPolicy Bypass -File helpers\windows\run.ps1 monitor-sys 3 2 | Select-Object -First 10`
   - Sai uma linha `{...}` a cada 3 s; `cpu`, `rx` e `tx` só a partir da segunda. Termina sozinho.
   - Compare com o Gerenciador de Tarefas: `memUsed` com "Em uso", `cpu` (valor próximo), `disks` com C:.
   - Baixe algo grande: `rx` deve ficar perto da velocidade do download, não o dobro. Repita com VPN, se usar.
2. **Áudio:** `powershell -ExecutionPolicy Bypass -File helpers\windows\run.ps1 monitor-audio | Select-Object -First 900`
   - Com música, saem umas 30 linhas de 16 dígitos por segundo, com graves à esquerda; em silêncio, só zeros, uma vez por segundo.
   - Troque a saída de som (alto-falante para fone): as linhas devem seguir a nova saída após 1 ou 2 segundos.
3. **Encerramento:** `cmd /c "powershell -ExecutionPolicy Bypass -File helpers\windows\run.ps1 monitor-sys 3 10 --stdin-lifeline < NUL"`
   - Deve terminar sozinho em poucos segundos, com no máximo uma linha.
4. **No Claude Code:** `claude --plugin-dir .`, depois `/monitor` e `/monitor-audio on`. Use o Windows Terminal; teste também a partir do PowerShell 7 (`pwsh`), se tiver.
   - Feche o Claude Code e rode `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Select-Object CommandLine`.
   - Nenhuma linha pode citar `run.ps1`.
