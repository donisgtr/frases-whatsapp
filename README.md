# FrasesZap — Salve suas frases pelo WhatsApp (API Oficial)

Aplicativo completo em **Node.js + SQLite** (zero dependências externas) para receber frases diretamente pela **API Oficial do WhatsApp (Meta Cloud API)**, organizar automaticamente por `#tags` e autor, consultar por comandos no próprio WhatsApp e gerenciar tudo em um painel web moderno.

---

## O que o app faz

- **Recebe frases pelo WhatsApp (Webhook Oficial Meta):** qualquer texto (ou legenda de imagem/documento) enviado para o seu número conectado na Meta Cloud API é salvo automaticamente no banco SQLite (`data/frases.db`).
- **Extração inteligente de `#tags` e `— Autor`:**
  - Exemplo enviado no WhatsApp:
    `“A persistência é o caminho do êxito.” — Charles Chaplin #motivacao #sucesso`
  - O app salva a frase limpa, separa o autor (`Charles Chaplin`) e cria as tags `#motivacao` e `#sucesso`.
- **Comandos direto no WhatsApp:**
  - `/buscar <palavra ou #tag>` — busca frases salvas
  - `/aleatoria` ou `/aleatoria #tag` — sorteia uma frase
  - `/tags` — lista todas as tags e quantidades
  - `/ultimas` — mostra as 5 últimas frases salvas
  - `/favoritas` — mostra frases favoritas
  - `/favoritar <id>` — marca/desmarca favorita
  - `/apagar <id>` — apaga uma frase pelo número
  - `/ajuda` — mostra a lista de comandos
- **Painel Web completo:** busca instantânea, filtros por coleção e tag, modo claro/escuro, sorteio de frase aleatória, edição/favoritos, exportação em `.txt`, `.md`, `.csv` (Excel) e `.json`, e **Simulador de WhatsApp integrado** para testar tudo antes mesmo de configurar a Meta.
- **Segurança pronta para produção:** validação opcional de assinatura `X-Hub-Signature-256`, lista branca de números autorizados (`ALLOWED_PHONE_NUMBERS`) e senha opcional para o painel web (`DASHBOARD_PASSWORD`).

---

## Como rodar localmente

Requer **Node.js 22.5+** (usa `node:sqlite` nativo, sem precisar instalar pacotes).

```bash
npm start
```

Abra no navegador: **http://localhost:3000**

Para rodar os testes automatizados:

```bash
npm test
```

---

## Como conectar na API Oficial do WhatsApp (Meta Cloud API)

1. Acesse [developers.facebook.com](https://developers.facebook.com/apps/), clique em **Criar aplicativo** (tipo *Empresa / Outro*) e adicione o produto **WhatsApp**.
2. Em **WhatsApp → Configuração da API**, copie:
   - **Token de acesso** → cole em `WHATSAPP_TOKEN` no arquivo `.env`
   - **ID do número de telefone** → cole em `WHATSAPP_PHONE_NUMBER_ID` no arquivo `.env`
3. (Recomendado) Coloque seu próprio número em `ALLOWED_PHONE_NUMBERS` (ex: `5511999998888`) para que apenas você consiga salvar frases no seu cofre.
4. **Exponha o app em HTTPS** (obrigatório pela Meta):
   - **No seu PC (rápido para testar):**
     ```bash
     cloudflared tunnel --url http://localhost:3000
     # ou
     ngrok http 3000
     ```
   - **Na nuvem (24h online):** suba esta pasta no GitHub e conecte no **Render** (o arquivo `render.yaml` já vem configurado) ou **Railway** / **Docker** (`Dockerfile` incluído).
5. No painel da Meta, vá em **WhatsApp → Configuração → Webhook → Editar**:
   - **URL de callback:** `https://SEU-DOMINIO/webhook`
   - **Token de verificação:** o mesmo valor de `WHATSAPP_VERIFY_TOKEN` no `.env` (padrão: `fraseszap_verify_2026`)
   - Clique em **Verificar e salvar** e, em **Campos do webhook**, clique em **Gerenciar** e assine o campo **`messages`**.

Pronto! Agora basta mandar uma frase no WhatsApp para o número configurado e ela aparecerá instantaneamente no seu painel web.
