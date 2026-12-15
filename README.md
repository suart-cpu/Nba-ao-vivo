# NBA Ao Vivo 🏀

Site da NBA com jogos ao vivo atualizando sozinho a cada 3 segundos, comentários lance a lance, tabela de pontuação estilo Sofascore, estatísticas, últimos confrontos, médias recentes dos jogadores, tabela Leste/Oeste, líderes da temporada, notícias em português e desfalques. Sem palpites nem odds de aposta.

Os dados vêm da ESPN e são buscados automaticamente — você não digita nada na mão. Não precisa de banco de dados nem de nenhuma senha/chave.

---

## Como publicar e pegar o link pros amigos

São dois passos: subir o código no **GitHub** e publicar no **Render** (plano grátis). Você já tem conta no GitHub (`suart-cpu`), então é rapidinho.

### Passo 1 — Criar o repositório no GitHub e subir os arquivos

1. Baixe o arquivo `codigo-nba-ao-vivo.zip` e **extraia** ele no celular ou no computador. Dentro tem uma pasta com os arquivos do site.
2. Entre no GitHub com a sua conta e toque no **+** (canto superior) → **New repository**.
3. Em **Repository name**, escreva: `nba-ao-vivo`
4. Deixe marcado **Public** e toque em **Create repository**.
5. Na página do repositório novo, toque em **uploading an existing file** (ou **Add file → Upload files**).
6. Selecione **todos os arquivos de dentro da pasta extraída** — atenção: são os arquivos de dentro (`server.js`, `package.json`, `README.md`, a pasta `public` etc.), **não** o ZIP e **não** a pasta fechada.
7. Toque em **Commit changes** e espera terminar de subir.

> Se pelo celular ficar difícil selecionar a pasta `public`, faz essa parte num computador ou usa o modo "site para computador" do navegador. O importante é a estrutura ficar assim no repositório:
>
> ```
> nba-ao-vivo/
> ├── server.js
> ├── package.json
> ├── render.yaml
> ├── Dockerfile
> ├── README.md
> └── public/
>     ├── index.html
>     ├── styles.css
>     └── app.js
> ```

### Passo 2 — Publicar no Render (grátis)

1. Entre em [render.com](https://render.com) e crie a conta / faça login (dá pra entrar com a conta do GitHub, é o jeito mais fácil).
2. Toque em **New +** → **Web Service**.
3. Conecte o GitHub se ele pedir, e escolha o repositório **`nba-ao-vivo`**.
4. Confira os campos:
   - **Name:** `nba-ao-vivo` (ou outro nome que você quiser — esse nome entra no link)
   - **Runtime / Language:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type / Plan:** **Free**
5. Toque em **Create Web Service** e espera o deploy terminar (alguns minutos na primeira vez). Quando aparecer **Live**, deu certo.
6. O link do seu site fica no topo da página do serviço, parecido com:
   `https://nba-ao-vivo.onrender.com`
   É esse link que você manda pros seus amigos. 🎉

Não precisa criar nenhuma variável de ambiente nem senha — o site não usa nenhuma.

### ⚠️ Aviso importante do plano grátis

No plano grátis, o Render **"dorme"** depois de um tempo sem ninguém acessar. Quando você ou um amigo abrir o link depois disso, a **primeira abertura pode demorar cerca de 1 minuto** pra acordar. Depois que acordou, funciona normal e rápido. Isso é normal do plano grátis, não é erro seu.

---

## Como atualizar o site depois

Se um dia você mudar algum arquivo, é só subir a versão nova no repositório do GitHub (mesmo caminho do Passo 1, item 5–7). O Render percebe a mudança e publica a versão nova sozinho.

## Rodar no seu computador (opcional, pra testar)

Se um dia tiver um notebook com Node.js instalado:

```bash
npm install
npm start
```

Depois abre `http://localhost:3000` no navegador.

## Como funciona por dentro (resumo)

- Um único serviço **Node + Express** (`server.js`) serve a página e as rotas `/api/*`.
- As rotas buscam os dados públicos da ESPN com um **cache curtinho (2,5 segundos)** no placar e no detalhe do jogo — assim vários amigos podem acessar ao mesmo tempo sem estourar limite de requisições, e a tela continua atualizando a cada 3 segundos.
- A nota dos jogadores na tabela de pontuação é **calculada no próprio site**, a partir dos números do jogo (não é a nota de outro site).
- Notícias de aposta/palpite/odds são filtradas e nunca aparecem.

## Limitações honestas

- Os dados são de uma API pública não oficial da ESPN: ela pode mudar ou sair do ar sem aviso, e aí alguma parte do site pode parar até ajustar o código.
- Escudos e fotos dos jogadores vêm dos servidores da ESPN; se ela bloquear, aparecem espaços vazios no lugar das imagens, mas os números continuam.
- O plano grátis do Render dorme (ver aviso acima) e tem limites de uso — pra você e seus amigos, resolve bem.
