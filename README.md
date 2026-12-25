# Gabriel Connect

## Baixar

[![Baixar para o PC controlado](docs/baixar-controlado.svg)](https://github.com/Victor-Gabriel43/gabriel-connect/releases/latest/download/GabrielConnect-PC-Controlado.exe)

[![Baixar para o PC que controla](docs/baixar-controle.svg)](https://github.com/Victor-Gabriel43/gabriel-connect/releases/latest/download/Gabriel.Connect_1.0.0_x64-setup.exe)

Clique, abra o arquivo baixado e siga o que aparecer na tela.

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
| `deploy/host/` | `install-host.ps1` prepara o PC controlado; `host-installer.nsi` gera o instalador dele |
| `deploy/client/setup-client.ps1` | Tailscale e RustDesk portátil no PC de casa (o instalador do app roda sozinho) |

## Desenvolvimento

```powershell
npm install
npm run tauri dev      # app com hot reload
npm run dev            # só a interface no navegador, com dados de exemplo
npm run tauri build    # instalador do app, em target/release/bundle/nsis/
& "$env:LOCALAPPDATA\tauri\NSIS-3.13\makensis.exe" deploy\host\host-installer.nsi   # instalador do PC controlado
```

Pré-requisitos: Node 20+, Rust (rustup), VS 2022 Build Tools (C++), WebView2.

## Instalar

Baixe em [Releases](../../releases/latest). Comece pelo PC que vai controlar.

1. **PC que controla:** abra `Gabriel.Connect_1.0.0_x64-setup.exe`.
2. **PC controlado:** abra `GabrielConnect-PC-Controlado.exe`.

Cada instalador baixa o que falta e abre a página de login do Tailscale. Use a **mesma conta** nos dois.
No PC controlado, ele pergunta qual PC pode controlar e pede uma senha nova (20 caracteres ou mais, sem aspas duplas nem barra invertida).
No fim, ele mostra o IP para colocar no app, em Ajustes › Conexão.

O Windows pode mostrar "O Windows protegeu o computador", porque os instaladores não têm assinatura digital paga.
Se você baixou desta página: **Mais informações › Executar assim mesmo**.

Depois, à mão: 2FA no RustDesk, "Disable key expiry" nos dois PCs no painel do Tailscale, BIOS "Restore on AC power loss".

## O instalador do PC controlado

### O que ele altera

- Instala o Tailscale, se faltar, e o RustDesk (instaladores oficiais, com SHA-256 conferido). O serviço do RustDesk inicia com o Windows.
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
