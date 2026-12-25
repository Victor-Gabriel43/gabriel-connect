# Gabriel Connect

Acesso remoto privado ao computador do mercado (Bananeiras) a partir do PC de casa (João Pessoa).

## Como funciona

```
PC de casa (João Pessoa)                     PC do mercado (Bananeiras)
 Gabriel Connect (Tauri)                      Serviço RustDesk (sem ninguém do lado)
   └ abre o RustDesk (portátil) ─ WireGuard ─ porta 21118, só aceita o IP do PC de casa
 Tailscale                                    Tailscale (modo unattended)
```

- **Rede:** Tailscale (WireGuard). Atravessa CGNAT, sem VPS e sem abrir porta no roteador.
- **Motor de tela remota:** RustDesk oficial, por IP direto dentro do túnel. Sem servidor público de ID.
- **App:** Tauri v2 (Rust + WebView2). A interface vem do design feito no Claude Design.

## Estrutura

| Pasta | O que tem |
|---|---|
| `src/` | Interface (TypeScript + CSS) — `main.ts` telas, `api.ts` ponte com o Rust, `icons.ts` |
| `src-tauri/src/lib.rs` | Backend: status do Tailscale, teste da porta, abrir/encerrar sessão, histórico, bandeja |
| `deploy/host/install-host.ps1` | Prepara o PC do mercado (rodar como Admin, uma vez) |
| `deploy/client/setup-client.ps1` | Baixa o RustDesk portátil verificado para o PC de casa |

## Desenvolvimento

```powershell
npm install
npm run tauri dev      # app com hot reload
npm run dev            # só a interface no navegador, com dados de exemplo
npm run tauri build    # instalador em src-tauri/target/release/bundle/nsis/
```

Pré-requisitos: Node 20+, Rust (rustup), VS 2022 Build Tools (C++), WebView2.

## Colocar para funcionar

1. **Nos dois PCs:** instale o Tailscale e entre na mesma conta (com 2FA).
2. **PC do mercado** (PowerShell como Administrador):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\deploy\host\install-host.ps1 -ControllerIp <IP Tailscale do PC de casa>
   ```
   Depois, à mão: 2FA no RustDesk, "Disable key expiry" nos dois PCs no painel do Tailscale, BIOS "Restore on AC power loss".
3. **PC de casa:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\deploy\client\setup-client.ps1
   ```
4. Abra o Gabriel Connect › Ajustes › Conexão › informe o IP Tailscale do mercado › Salvar › Conectar.

Conferir o mercado a qualquer momento: `install-host.ps1 -ControllerIp <ip> -VerifyOnly`.

## Preparar o PC que será controlado

No PC controlado só entra o `install-host.ps1`. O app fica apenas no PC de casa.

1. Instale o Tailscale (<https://tailscale.com/download>) e entre na **mesma conta** do PC de casa.
2. Nesta página: **Code › Download ZIP**. Extraia o ZIP.
3. Na pasta extraída, entre em `deploy\host`, clique com o botão direito num espaço vazio e escolha **Abrir no Terminal**.
4. Abra um PowerShell **como Administrador** nessa mesma pasta:
   ```powershell
   Start-Process powershell -Verb RunAs -ArgumentList "-NoExit -Command Set-Location -LiteralPath '$PWD'"
   ```
5. Na janela nova, troque o IP pelo do PC de casa e rode:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-host.ps1 -ControllerIp 100.x.y.z
   ```
6. Crie a senha quando ele pedir: 20 caracteres ou mais, sem aspas duplas nem barra invertida.

Para conferir depois, rode o mesmo comando com `-VerifyOnly` no fim.

### O que ele altera

- Instala o RustDesk (MSI oficial, com SHA-256 conferido) e o serviço dele, que inicia com o Windows.
- Define a senha permanente e as opções do RustDesk: sem servidor público, acesso por IP na porta 21118, só o IP do PC de casa.
- Cria duas regras no Firewall do Windows, com nomes que começam por `Gabriel Connect`.
- Liga o modo unattended do Tailscale.
- Desliga suspensão e hibernação na tomada. Ele mostra os valores antigos: anote para desfazer.

### Como desfazer (PowerShell como Administrador)

```powershell
Get-NetFirewallRule -DisplayName 'Gabriel Connect*' | Remove-NetFirewallRule
& 'C:\Program Files\Tailscale\tailscale.exe' set --unattended=false
powercfg /change standby-timeout-ac 10     # valor antigo em MINUTOS (segundos / 60)
powercfg /change hibernate-timeout-ac 0    # idem
```

Depois desinstale o RustDesk em Configurações › Aplicativos. Se o Tailscale não for mais usado, desinstale também.

## Segurança

- O mercado não registra em servidor público; só aceita conexões vindas do túnel e do IP do PC de casa.
- O app se recusa a conectar em IP fora de `100.64.0.0/10`.
- O aviso de sessão do RustDesk fica sempre visível no mercado. Seu pai e quem usa o PC devem saber do acesso.
- Senhas não ficam em arquivo nem no repositório.
