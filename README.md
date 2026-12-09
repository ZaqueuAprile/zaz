# Portfólio

Vite + React + TypeScript, com Tailwind CSS v4 e Motion (antigo Framer Motion).
Cada projeto é uma página própria do mesmo build.

## Projetos

| # | Projeto | Caminho | Código |
|---|---------|---------|--------|
| 01 | Bossa Cucina — restaurante, site conceitual | `/bossa-cucina/` | `src/projetos/bossa-cucina/` |
| 02 | Gaivota — pousada em Santo André | `/pousada-gaivota/` | `src/projetos/pousada-gaivota/` |
| 03 | Seu Beira Mar — cardápio de restaurante | `/seu-beira-mar/` | `src/projetos/seu-beira-mar/` |
| 04 | Aprile — tecnologia e gestão | `/aprile/` | `aprile/index.html` |
| 05 | Apostila de Cozinha — boas práticas, bases e massas | `/apostila-cozinha/` | `apostila-cozinha/index.html` |

### Aprile

Site da própria empresa (tecnologia e gestão para pousadas e restaurantes da
Costa do Descobrimento), num único arquivo: `aprile/index.html`. Lora nos
títulos, Manrope no texto e as cores do Painel Aprile.

A chave **Pousada / Restaurante** no topo troca a página inteira: título, foto,
números do setor (com fonte), planos, adicionais, a conta de retorno e as
demonstrações. Os planos e preços vêm do Painel Aprile:

- Pousadas: Reputação, Venda Direta e Venda Direta Completo.
- Restaurantes: Reputação, Mesa Cheia e Mesa Cheia + Gestão (dashboard e
  relatório semanais com CMV, DRE e fluxo de caixa, mais engenharia de cardápio).

Demonstrações interativas: atendimento no WhatsApp (pousada e restaurante), site com reserva direta
(espaço para vídeo), guia do quarto por NFC, cardápio em português, espanhol e
inglês, placas de avaliação, cartão fidelidade na carteira do celular (carimbos,
aviso de prêmio e convite para quem some há 30 dias) e o dashboard de gestão (vendas e CMV,
DRE, fluxo de caixa previsto e engenharia de cardápio) com o relatório semanal
imprimível. Há um modo apresentação e endereços diretos como
`#restaurante/gestao` ou `#pousada/guia`.

Cada adicional da tabela abre, pela seta à direita, uma explicação com prazo
e forma de cobrança (textos em `XINFO`, no `<script>`) e o botão **ver
demonstração**, que abre a demonstração numa janela: site em três idiomas, checklist de limpeza, painel de
ocupação e preço, anúncio revisado, Rede Aprile, fila de espera, delivery
próprio e checklist de abertura.

Os itens de cada plano também abrem uma explicação pela seta (textos em
`PINFO`), e todos os itens que não são "Tudo do…" têm demonstração: perfil do
Google, respostas às avaliações, relatório mensal, motor de reservas, links do
Google, ficha do hóspede, reunião mensal, gravação dos vídeos e fichas técnicas. Um **carrinho flutuante** junta plano e adicionais: os botões "Quero o
plano", "Quero esta solução", "Quero este adicional" e "Adicionar ao carrinho"
colocam o item no carrinho (um plano por tipo de negócio), que mostra o total de
implantação e de mensalidade e envia o pedido pelo WhatsApp. Para o texto do
pedido já chegar escrito na conversa, preencha `WHATSAPP_NUMERO` (DDI + DDD +
número, só dígitos); sem ele, o texto é copiado e o link de `WHATSAPP` é aberto.

**Hub do cliente** (`aprile/hub/index.html`, publicado em `/aprile/hub/`):
protótipo clicável do sistema que o dono usa, com dados de exemplo e a chave
Restaurante / Pousada. Módulos: Início (o que precisa de atenção hoje),
Cardápio ou Guia e site (edita nos três idiomas e publica, com prévia no
celular), Gestão (visão geral, fichas técnicas, DRE, fluxo de caixa e
relatórios semanais), Operação ou Quartos (checklists, fila, delivery, status
dos quartos e manutenção), Clientes ou Hóspedes (fidelidade, convites e
pesquisa pós-estadia) e Conta (plano, adicionais e cadastro da equipe).
No restaurante: fichas técnicas com ingredientes editáveis, modelos de checklist
editáveis, pedidos do bot para marcar como lançados no sistema da casa e fila de
espera com cronômetro depois do aviso (alerta em todo o Hub, +5 minutos ou passar
a vez; quem passa 3 vezes sai). Na pousada, cada quarto pode ter o
checklist de limpeza próprio (ou usar o padrão da pousada), com itens de marcar
ou de foto obrigatória e a opção de aplicar o mesmo checklist a outros quartos.
A fila abre numa tela própria para a recepção em
`/aprile/hub/#restaurante/fila-tela` e fica sincronizada entre as abas.
Cartão fidelidade: em Clientes, "Ler cartão" abre a câmera e lê o QR Code do
cartão (BarcodeDetector ou jsQR, que fica em `aprile/hub/vendor/` e só carrega
quando precisa). Também dá para buscar pelo código de 6 dígitos, pelo nome ou
pelo WhatsApp. A ficha do cliente adiciona ponto (por visita ou pelo valor da
conta, com limite de 1 por dia que só a gerência libera), resgata o prêmio e
mostra o histórico, que pode ser desfeito. O cartão como o cliente vê na
carteira fica em `/aprile/hub/#restaurante/cartao`, nos modelos da Apple Wallet
(storeCard: selos na faixa `strip`, regra e termos no verso) e do Google Wallet
(loyalty: selos no `heroImage`, regra nos detalhes), com a opção de mostrar o
nome de cada campo e a prévia do aviso de ponto. A câmera só abre em https.
Avaliações, conversas do WhatsApp e reservas ficam fora, nos sistemas de origem.

Para pôr o vídeo do site, preencha `VIDEO_SITE` no início do `<script>` com um
link do YouTube ou o caminho de um `.mp4`. Planos, adicionais e o link do
WhatsApp ficam nas constantes do mesmo bloco.

### Seu Beira Mar

Cardápio visual de um restaurante de frutos do mar na praia, pensado para abrir
pela etiqueta NFC da mesa. A página desce do mar (azul fundo, no topo) até a
areia, com ondas em SVG entre as seções; Playfair Display + Karla, coral só nos
preços e nos botões. Cada prato é um cartão com a miniatura do seu vídeo; tocar
nele abre um player em tela cheia, como os stories, onde deslizar para o lado
passa de um prato ao outro e tocar pausa. O player esconde os controles e as
faixas de título do YouTube (`components/Player.tsx`). Uma barra de categorias
acompanha a rolagem. Pratos, preços, link do vídeo de cada prato (campo `video`), horários,
endereço e WhatsApp ficam em `src/projetos/seu-beira-mar/dados.ts`.

### Gaivota

Site de uma pousada na beira do rio, a poucos metros da praia, em Santo André
(Santa Cruz Cabrália, BA). Inspirado em hotelaria de luxo silenciosa: fundo de
areia, serifa leve (Newsreader) com uma frase em itálico, fotos grandes e muito
espaço. As cores saem da logo, redesenhada em vetor em `components/Logo.tsx`.
O vídeo da abertura, vertical, ocupa a tela no celular e fica num arco, como o
portão da pousada, no computador. Reservas pelo WhatsApp: preencha `WHATSAPP`
em `src/projetos/pousada-gaivota/dados.ts`.

### Bossa Cucina

Redesenho minimalista do site de uma casa de massas à beira do rio. A parede do
salão tem uma linha preta que desenha o rio; aqui essa linha é o site inteiro:
desce pelas margens, atravessa a página entre as seções e se desenha conforme a
rolagem (`components/Rio.tsx`). Tipografia Instrument Serif + Albert Sans, o
lema em Covered By Your Grace, e verde-oliva só na seção do rio.

Para ativar o envio da reserva pelo WhatsApp, preencha `WHATSAPP` em
`src/projetos/bossa-cucina/dados.ts`.

## Comandos

```bash
npm install
npm run dev      # servidor de desenvolvimento
npm run build    # build de produção em dist/
npm run lint     # oxlint

# Um projeto como um único .html (código, fontes e fotos embutidos),
# para abrir direto no celular sem servidor. Sai em dist-arquivo/<projeto>/index.html
PROJETO=bossa-cucina npm run build:arquivo
```

## Estrutura

- `src/App.tsx` — índice do portfólio
- `src/projetos/<nome>/` — código de cada projeto; a página de entrada fica em `<nome>/index.html`
- `src/lib/utils.ts` — helper `cn()` para combinar classes Tailwind
- `components.json` — configuração shadcn; componentes vão para `src/components/ui`
- Alias `@/` aponta para `src/`

## Ferramentas de IA

- `.claude/skills/` — skills UI/UX Pro Max e 21st.dev
- `.mcp.json` — servidor MCP do 21st.dev; defina `API_KEY_21ST` (chave em https://21st.dev/mcp)

### Bot de WhatsApp (Aprile)

Atendente automático no WhatsApp de cada restaurante cliente. Desenho em
`docs/superpowers/specs/2026-11-20-bot-whatsapp-design.md` e plano em
`docs/superpowers/plans/2026-11-20-bot-whatsapp.md`.

- Código: `supabase/functions/_shared/bot/` (lógica testada no Node) e
  `supabase/functions/whatsapp-webhook/index.ts` (entrada da Edge Function).
- Testes: `npm run test:bot`. Checagem de tipos: `npx tsc -p supabase/tsconfig.json`.
- Dados de cada restaurante: um JSON como `bot/restaurantes/exemplo.json`.
- Simular uma conversa sem WhatsApp:
  `ANTHROPIC_API_KEY=... npx tsx scripts/bot/simular.ts bot/restaurantes/exemplo.json "Nome"`.
- Carregar um restaurante no banco:
  `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/bot/carregar-dados.ts <dados.json> --name "Nome" --instance <instancia> --token <token> --team <telefone>`.
- Publicar: `npx supabase db push`, depois
  `npx supabase secrets set ANTHROPIC_API_KEY=... UAZAPI_BASE_URL=https://<sub>.uazapi.com WEBHOOK_SECRET=...`
  e `npx supabase functions deploy whatsapp-webhook --no-verify-jwt`. Na uazapi, apontar o webhook
  da instância para `https://<projeto>.functions.supabase.co/whatsapp-webhook?k=<WEBHOOK_SECRET>`,
  só com o evento de mensagens. `BOT_MODEL` troca o modelo (padrão `claude-haiku-5-5`).
- Lembrete de reserva: `npx supabase functions deploy reservation-reminders --no-verify-jwt` e
  `npx supabase secrets set CRON_SECRET=<segredo longo>`. A função exige o cabeçalho `x-cron-secret`
  igual a `CRON_SECRET` (senão responde 401). Agendar a cada 15 minutos no SQL Editor (pg_cron + pg_net;
  o segredo vai só aqui, nunca no repositório):
  ```sql
  select cron.schedule('reservation-reminders', '*/15 * * * *', $$
    select net.http_post(
      url := 'https://<projeto>.functions.supabase.co/reservation-reminders',
      headers := '{"x-cron-secret": "<segredo>"}'::jsonb
    );
  $$);
  ```
- Antes de publicar, trocar `supabase/functions/_shared/bot/fixtures/uazapi-message.json` por
  mensagens reais capturadas e rodar os testes: os nomes de campo da uazapi foram assumidos.

### Hub Aprile — bot de comprovantes

Bot de um número de WhatsApp único que lê fotos, PDFs e textos de pagamento nos grupos dos restaurantes e cria
lançamentos `a_conferir` em Finanças (nunca confirmados). Desenho em
`docs/superpowers/specs/2026-12-09-bot-comprovantes-design.md`.

- Código: `supabase/functions/_shared/finbot/` (lógica testada no Node) e
  `supabase/functions/fin-bot-webhook/index.ts` (entrada da Edge Function).
- Publicar: `npx supabase db push`, depois
  `npx supabase secrets set UAZAPI_BASE_URL=https://<sub>.uazapi.com FIN_BOT_INSTANCE_TOKEN=<token da instância> FIN_BOT_WEBHOOK_SECRET=<segredo longo> ANTHROPIC_API_KEY=...`
  (`FIN_BOT_MODEL` troca o modelo; padrão `claude-sonnet-5-5`) e
  `npx supabase functions deploy fin-bot-webhook --no-verify-jwt`. `SUPABASE_URL` e
  `SUPABASE_SERVICE_ROLE_KEY` o Supabase já injeta. Nada disso vai para o app nem para o repositório.
- Webhook: na uazapi, apontar a instância do bot para
  `https://<projeto>.functions.supabase.co/fin-bot-webhook?k=<FIN_BOT_WEBHOOK_SECRET>`, só com o evento de
  mensagens, e marcar para ignorar mensagens enviadas pelo próprio número.
- Grupos: adicionar o número do bot ao grupo de WhatsApp de cada restaurante. A primeira mensagem do grupo o
  cadastra sem restaurante (o bot não faz nada ainda).
- Ligar o grupo: no app, em Finanças, Configurar, escolher o restaurante do grupo que apareceu e ativá-lo.
  Só então o bot lê as mensagens: reage com ✅ quando lança e ❓ quando não consegue.
- Os comprovantes ficam no bucket `fin-comprovantes`, em `<restaurante>/bot/<id da mensagem>.<ext>`
  (imagem jpeg, png ou webp, ou PDF, até 10 MB). O conteúdo das mensagens não vai para o log.

### Hub Aprile — notas da SEFAZ

Notas fiscais de compra (NF-e) que entram em Finanças como lançamentos `a_conferir` (nunca confirmados).
Desenho em `docs/superpowers/specs/2026-12-10-notas-sefaz-design.md`. Esta parte cobre o envio de XML pelo
Hub, o certificado A1 e a busca automática na SEFAZ.

- Código: `supabase/functions/_shared/nfe/` (lógica testada no Node) e
  `supabase/functions/fin-nfe-xml/index.ts` (entrada da Edge Function).
- Publicar: `npx supabase db push` e `npx supabase functions deploy fin-nfe-xml` (exige login, JWT, o padrão).
  Variáveis: `HUB_ORIGIN` (origem do app, como nas outras funções); `SUPABASE_URL`, `SUPABASE_ANON_KEY` e
  `SUPABASE_SERVICE_ROLE_KEY` o Supabase já injeta. Nenhum segredo novo.
- Enviar XML: só dona ou suporte do restaurante (checado no banco por `fin_can_admin`). Até 50 arquivos por
  envio, de até 1 MB cada; a resposta traz um texto por arquivo (Lançada, Já estava no Hub, Recusada: nota de
  outro CNPJ, Não é uma NF-e, Cancelamento registrado...). O CNPJ do restaurante precisa estar cadastrado
  (pelo suporte); nota de outro CNPJ é recusada.
- Os XMLs ficam no bucket `fin-comprovantes`, em `<restaurante>/nfe/<chave>.xml`. O conteúdo dos XMLs não vai
  para o log.

**Certificado e busca automática na SEFAZ**

- Chave de cifra do certificado (uma vez; guarde uma cópia fora do Supabase, sem ela os certificados
  cadastrados não abrem): `openssl rand -base64 32`, e então
  `npx supabase secrets set FIN_NFE_KEY=<valor>`. `CRON_SECRET` é o mesmo do lembrete de reserva.
- Publicar:
  ```
  npx supabase functions deploy fin-nfe-certificado
  npx supabase functions deploy fin-nfe-sync --no-verify-jwt
  ```
  `fin-nfe-certificado` exige login (dona/suporte enviam o `.pfx` pelo Hub). `fin-nfe-sync` é aberta e se
  protege com `x-cron-secret`.
- Agendamento a cada 15 minutos (SQL Editor; pg_cron e pg_net ligados; o segredo vai só aqui). Quem decide
  se um restaurante consulta é a `proxima_em` dele: a SEFAZ é consultada no máximo 1 vez por hora por
  restaurante (só volta antes disso para continuar um lote pendente). Se já existe o agendamento antigo de
  hora em hora, troque com `select cron.unschedule('fin-nfe-sync');` antes:
  ```sql
  select cron.schedule('fin-nfe-sync', '*/15 * * * *', $$
    select net.http_post(
      url := 'https://<projeto>.functions.supabase.co/fin-nfe-sync',
      headers := '{"x-cron-secret": "<segredo>"}'::jsonb
    );
  $$);
  ```
  Cada rodada consulta no máximo 5 lotes por restaurante, manda num lote só (até 20) a Ciência da operação
  dos resumos que ainda não a têm (reenviada nas rodadas seguintes até ser registrada) e responde
  `{ restaurantes, novas }`. Cada chamada à SEFAZ tem 30 s de limite. Erros por restaurante aparecem em
  Configurar (e no log só como código/nome do erro, nunca conteúdo de nota). Trocar o CNPJ do restaurante
  zera o NSU da busca; remover o certificado não.
- **Plano B:** a consulta exige TLS com certificado de cliente (`Deno.createHttpClient`). Se o Edge Runtime
  não aceitar (a SEFAZ responde recusando o certificado, ou o runtime nem cria o cliente), a mesma lógica
  (`_shared/nfe/sincronizar.ts`) deve rodar num script Node agendado. Ainda não implementado: decidir depois
  do primeiro teste real com um certificado de verdade.

### Hub Aprile (app)

App web do restaurante (login, Equipe e, depois, Bot e Reservas), publicado em
`https://<usuario>.github.io/<repo>/aprile/app/`. Tudo roda no Supabase. Passo a passo:

1. **Criar o projeto no Supabase** (supabase.com, "New project"). Anote a URL do projeto, a chave
   `anon` e a chave `service_role` (Project Settings, API).
2. **Aplicar as migrações, em ordem.** Com a CLI: `npx supabase link --project-ref <ref>` e
   `npx supabase db push`. Os arquivos em `supabase/migrations/` já têm a ordem certa pelo nome
   (`20261120000000_bot`, `20261208000000_hub_base`, `..._pin_failures`, `..._hub_bot`, `..._reservas`).
3. **Publicar as 4 funções:**
   ```
   npx supabase functions deploy staff-admin
   npx supabase functions deploy staff-pin-login --no-verify-jwt
   npx supabase functions deploy whatsapp-webhook --no-verify-jwt
   npx supabase functions deploy reservation-reminders --no-verify-jwt
   ```
   Publique `whatsapp-webhook` e `reservation-reminders` só quando o módulo do bot for ligado: sem os
   segredos do passo 4 (`ANTHROPIC_API_KEY`, `UAZAPI_BASE_URL`, `WEBHOOK_SECRET`, `CRON_SECRET`) elas
   falham ao iniciar.
   `staff-admin` exige login (JWT, o padrão). As outras três são abertas (`verify_jwt = false`, já em
   `supabase/config.toml`) e se protegem sozinhas: PIN com limite de tentativas, `WEBHOOK_SECRET`
   e `CRON_SECRET`.
4. **Segredos das funções** (`npx supabase secrets set NOME=valor ...`; nunca vão para o repositório):
   - `HUB_ORIGIN`: endereço do app só com a origem, ex. `https://<usuario>.github.io` (libera o navegador).
   - Só quando o bot for usado: `ANTHROPIC_API_KEY`, `UAZAPI_BASE_URL`, `WEBHOOK_SECRET`
     (e, se quiser trocar o modelo, `BOT_MODEL`).
   - Só quando o lembrete de reserva for usado: `CRON_SECRET` (e `UAZAPI_BASE_URL`).
   - `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` o Supabase já injeta nas funções.
5. **Autenticação** (Authentication, URL Configuration): em *Site URL* e em *Redirect URLs* coloque o
   endereço exato do app, **com a barra final**: `https://<usuario>.github.io/<repo>/aprile/app/`.
   Os e-mails de convite e de recuperar senha levam a esse endereço; se ele não estiver na lista, o
   link não funciona.
6. **Variáveis de build no GitHub** (Settings, Secrets and variables, Actions, aba **Variables**):
   `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`. A chave `anon` é pública por desenho (vai dentro do
   site; quem protege os dados é a segurança por linha do banco). A chave `service_role` **nunca** vai
   aqui nem em nenhum arquivo do site: ela dá acesso total. Sem as variáveis o build passa e o app
   mostra um aviso de configuração.
7. **Cadastrar o restaurante** (na sua máquina, com a `service_role` só no terminal):
   ```
   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=... \
   HUB_URL=https://<usuario>.github.io/<repo>/aprile/app/ APRILE_SUPORTE_EMAIL=suporte@seu-dominio \
   npx tsx scripts/hub/cadastrar-restaurante.ts --nome "Nome do restaurante" \
     --dona-nome "Maria" --dona-email maria@exemplo.com [--cnpj 00.000.000/0001-00] [--tz America/Bahia] \
     [--instancia <id-uazapi> --token <token-da-instancia>]
   ```
   (ou `--arquivo restaurante.json` com `name`, `cnpj`, `timezone`, `donaName`, `donaEmail`, `instance`,
   `instanceToken`.) O script cria o restaurante com um código de 6 caracteres, guarda o token da
   instância, cria as configurações de reserva padrão (as janelas ficam para depois), convida a Dona
   por e-mail e cria o membro "Suporte Aprile". Pode rodar de novo: se o restaurante já existe
   (mesmo CNPJ ou nome), mostra o código e só completa o que faltar. Ao final imprime o **código do
   restaurante**.
8. **Como a equipe entra:** a Dona (e o suporte) entram com e-mail e senha pelo convite. Gerente,
   atendente e cozinha entram com **código do restaurante + nome + PIN**, cadastrados pela Dona na
   página Equipe.

Testes do app e do script: `npm run test:bot`.

**Módulos adiados.** Bot, Reservas e o lembrete por cron já existem no código, mas estão desligados
no menu: a lista `MODULOS_ATIVOS` em `aprile/app/src/lib/modulos.ts` só tem `inicio` e `equipe`.
Para ligar, inclua os módulos ali. O lembrete de reserva precisa deste agendamento (SQL Editor;
pg_cron e pg_net ligados; o segredo vai só aqui):

```sql
select cron.schedule('reservation-reminders', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://<projeto>.functions.supabase.co/reservation-reminders',
    headers := '{"x-cron-secret": "<segredo>"}'::jsonb
  );
$$);
```

### Hub Aprile — importar histórico financeiro

Traz as planilhas de um restaurante (livro caixa, mapa de faturamento, DRE, custo fixo, consumo dos sócios e
cardápio) para o Hub, em dois passos. Precisa de `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` e roda do seu
computador. **Use uma pasta fora do repositório** para a saída: são dados da cliente (o comando avisa se não for).

1. Ler. Escreve `ligacao.json` (abas, classificação → folha, letras de pagamento, categorias do cardápio, meses
   só com DRE, sócios) e `pendencias.csv` (aba, linha, motivo, texto), e imprime as pendências agrupadas por motivo:

   ```
   npx tsx scripts/fin/importar-historico.ts ler --restaurante <id> --arquivo planilha.xlsx --saida ../trabalho/
   ```

2. Revisar `ligacao.json` com a dona: preencha `folha` de cada classificação (copie de `sugestao` quando estiver
   certa; `null` não grava a linha, vai para as pendências), as letras do cardápio (`letrasCardapio`) e o sócio
   quando a folha for de sócio. Entrada de pró-labore vira "Empréstimo do sócio".
3. Importar. Sem `--confirmar`, só mostra o que gravaria e a conferência com o DRE da planilha (só as diferenças):

   ```
   npx tsx scripts/fin/importar-historico.ts importar --restaurante <id> --arquivo planilha.xlsx --ligacao ../trabalho/ligacao.json
   npx tsx scripts/fin/importar-historico.ts importar ... --confirmar
   ```

- Todas as vendas diárias vêm do mapa (forma e canal "não informado"). Dia que só existe no livro ou só no mapa
  vai para as pendências.
- Pode rodar de novo: a nova importação apaga só o que veio da importação anterior do restaurante e regrava;
  lançamentos manuais e recorrências não são tocados. Se a gravação parar no meio, o erro diz o que já foi escrito;
  é só rodar de novo.
- Se algum mês que a importação toca estiver fechado, ela para antes de apagar ou gravar e lista os meses.
- Depois de gravar, as escolhas de folha que diferem da sugestão viram apelidos (`fin_aliases`).

### Apostila de Cozinha

Link publicado (GitHub Pages): https://zaqueuaprile.github.io/zaz/apostila-cozinha/

Presente de despedida do Zaqueu para a equipe de um restaurante de massas
italianas, num único arquivo: `apostila-cozinha/index.html` (HTML, CSS e JS
juntos, sem build e sem dependências; as fontes Young Serif, Lexend e Caveat
vêm do Google Fonts, com fonte do sistema como reserva). Todo o conteúdo e
todos os números vêm da apostila; o que está vazio nela aparece como
"a completar".

Além da apostila original, a página traz as receitas passadas depois pelo
Zaqueu, todas em gramas: a massa fresca da casa (com ovos e gemas em gramas),
as massas do chifferi e do cavatelli e o pão focaccia da casa (com contador de
dobras). Também tem a seção 4.5 Facas e cortes e a 4.6 Amolar a faca e usar a
chaira, e uma frase sobre gastronomia em cada parte.

A equipe também pode criar os próprios POPs e checklists, com um assistente
que explica cada parte (nome, quando, material, passos, porquê; ou nome,
momento e itens), revisa o texto enquanto a pessoa escreve (verbo no começo,
uma ação por passo, números em vez de palavras vagas, cronômetro quando o
passo tem tempo) e confere tudo no fim. O que é criado fica no aparelho
(`localStorage`) e funciona como os da apostila; o botão Compartilhar gera um
link `#importar-…` que guarda o POP ou a lista no celular de quem abrir.

Ferramentas por parte: progresso de leitura; termômetro interativo e gerador
de etiqueta; POPs passo a passo com cronômetros e calculadora de solução
clorada; checklists salvos no aparelho com "novo turno" e impressão; mapa dos
métodos, diagnóstico "fritando ou cozinhando?", quiz, cortes clássicos em escala e "chaira ou pedra?"; árvore dos molhos e
calculadoras de mirepoix, roux e bechamel, mais "salve o seu molho"; caminho
da massa, calculadora da massa da casa e da panela, guia de formatos e
cronômetro; cardápio com busca e anotação da regulagem da máquina; fichas
técnicas escaláveis com a conta explicada, lista de produção e compras e
modo cozinha (Wake Lock); glossário com busca e flashcards. Os dados ficam no
`<script>` marcado como DADOS e o progresso, no `localStorage` do aparelho.
