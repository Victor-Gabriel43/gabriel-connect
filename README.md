# Gabriel Connect

Acesso remoto privado entre os seus computadores, no estilo do AnyDesk.

## Baixar

[![Baixar o Gabriel Connect](docs/baixar.svg)](https://github.com/Victor-Gabriel43/gabriel-connect/releases/latest/download/GabrielConnect.exe)

O mesmo instalador serve para os dois computadores.

## Usar

1. Instale nos dois PCs. Entre na **mesma conta** do Tailscale nos dois.
2. No PC que vai ser acessado, deixe o Gabriel Connect aberto. O número dele aparece na tela.
3. No seu PC, digite esse número e clique em **Conectar**.
4. A pessoa do outro lado clica em **Aceitar**. Pronto: você vê a tela e usa o mouse e o teclado.

O Windows pode mostrar "O Windows protegeu o computador", porque o instalador não tem assinatura digital paga.
Se você baixou desta página: **Mais informações › Executar assim mesmo**.

## Como funciona

```
Seu PC                                       Outro PC
 Gabriel Connect                              Gabriel Connect
   └ abre a tela remota ────── WireGuard ───── motor escondido, porta 21118
 Tailscale (mesma conta)                      └ mostra o pedido: Aceitar ou recusar
```

- **Número:** 9 dígitos, calculados do endereço do PC no Tailscale. Os 2 últimos conferem erro de digitação.
- **Rede:** Tailscale (WireGuard). Atravessa CGNAT, sem VPS e sem abrir porta no roteador.
- **Motor de tela remota:** RustDesk oficial, que já vem dentro. Sem servidor público de ID.
- **App:** Tauri v2 (Rust + WebView2). A interface vem do design feito no Claude Design.

### Limites

- Sem ninguém do outro lado para aceitar, não entra. O acesso sem ninguém usa o `deploy/host/` (em teste).
- Para controlar também janelas de administrador, a pessoa de lá clica em **Aceitar e elevar** e confirma o aviso do Windows.
- A janela com a tela remota ainda é a do RustDesk.

## Estrutura

| Pasta | O que tem |
|---|---|
| `src/` | Interface (TypeScript + CSS) — `main.ts` telas, `api.ts` ponte com o Rust, `icons.ts` |
| `src-tauri/src/lib.rs` | Backend: status do Tailscale, teste da porta, abrir/encerrar sessão, histórico, bandeja |
| `deploy/client/setup-client.ps1` | Tailscale e permissão no firewall (o instalador do app roda sozinho) |
| `deploy/host/` | Acesso sem ninguém do lado, com senha e serviço do RustDesk. Em teste |

## Desenvolvimento

```powershell
npm install
powershell -ExecutionPolicy Bypass -File deploy\get-engine.ps1   # uma vez: motor RustDesk, com SHA-256 fixo
npm run tauri dev      # app com hot reload
npm run dev            # só a interface no navegador, com dados de exemplo
npm run tauri build    # instalador do app, em target/release/bundle/nsis/
cargo test --lib --manifest-path src-tauri/Cargo.toml   # testes do backend
& "$env:LOCALAPPDATA\tauri\NSIS-3.13\makensis.exe" deploy\host\host-installer.nsi   # instalador do acesso sem ninguém do lado
```

Pré-requisitos: Node 20+, Rust (rustup), VS 2022 Build Tools (C++), WebView2.

## O que o instalador altera

- Copia o app para `%LOCALAPPDATA%\Gabriel Connect`.
- Instala o Tailscale, se faltar (instalador oficial, com SHA-256 conferido), e abre a página de login.
- Cria uma regra no Firewall do Windows, `Gabriel Connect - Receber pedidos`: só o motor, só a porta 21118, só a rede privada (`100.64.0.0/10`).
- O app passa a iniciar com o Windows. Dá para desligar em Ajustes.
- O app grava as opções do motor em `%APPDATA%\RustDesk\config\RustDesk2.toml`. A primeira cópia do arquivo antigo fica em `RustDesk2.toml.bak`.

## Acesso sem ninguém do lado (em teste)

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

## Licença do motor

Os instaladores levam o [RustDesk 1.5.5](https://github.com/rustdesk/rustdesk/tree/1.5.5) oficial, sem modificação, sob a licença AGPL-3.0. O código-fonte e a licença estão nesse link.

## Segurança

- Quem não está na sua conta do Tailscale não consegue nem pedir acesso.
- Cada acesso precisa do clique de quem está no PC. Dá para desligar os pedidos na tela inicial.
- O app se recusa a conectar em IP fora de `100.64.0.0/10`.
- A pessoa acessada vê a sessão aberta e pode encerrar.
- Este projeto não grava senhas em arquivo nem no repositório.
