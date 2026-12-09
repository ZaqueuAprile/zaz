# Bot de comprovantes — desenho

Projeto 2 do financeiro do Hub Aprile. Sai do desenho do financeiro (`2026-12-09-hub-financeiro-design.md`, linhas 26–28, 37, 67, 80 e 316) e se apoia no que o projeto 1 já deixou pronto: `fin_entries.status = 'a_conferir'`, `origin = 'bot'`, `receipt_path`, o bucket privado `fin-comprovantes` e o botão "Aprovar" no Livro Caixa.

O dono pediu para seguir sem perguntas ("pode seguir com o que achar mais provável"). Tudo marcado **[decisão Aprile/Claude]** foi decisão minha, para ele conferir.

## Por quê

Hoje a equipe de cada restaurante já manda foto de boleto, nota e comprovante de Pix num grupo de WhatsApp do financeiro, e alguém digita tudo depois na planilha. O bot tira a digitação: lê o que chega no grupo e deixa o lançamento pronto, "a conferir". A dona ou a Aprile só confere e aprova no Hub. Nada entra no DRE, no fluxo ou nos painéis antes da aprovação.

## Metas

- Cada foto ou PDF de comprovante, boleto ou nota que chegar no grupo do financeiro de um restaurante vira um lançamento `a_conferir` com o arquivo anexado, em até um minuto.
- Valor, data, vencimento, fornecedor, forma de pagamento e se já foi pago vêm preenchidos quando dá para ler; a conta (folha) vem sugerida quando o fornecedor é conhecido.
- A dona e a Aprile veem a fila "A conferir" com a foto ao lado, corrigem o que precisar e aprovam ou descartam.
- Nada se perde: toda mensagem do grupo que o bot tentou ler fica registrada, inclusive as que deram erro, e aparece no Hub.

## Fora do escopo

- Responder em texto no grupo, conversar, tirar dúvidas. O bot só reage com um emoji.
- Notas da SEFAZ / NF-e por chave (projeto 3).
- Áudio, vídeo, figurinha.
- Ler mensagens antigas do grupo (antes de o grupo ser ligado a um restaurante).
- Editar ou aprovar lançamento pelo WhatsApp.

## Não pode acontecer

- Um lançamento do bot contar no DRE, no fluxo ou em qualquer painel antes de aprovado.
- O bot lançar em folha de sócio (pró-labore, retirada, distribuição, empréstimo de sócio). A gerente nunca pode ver isso, e o bot não tem como saber.
- A mesma mensagem virar dois lançamentos (o WhatsApp reenvia webhooks).
- Uma foto de um restaurante cair no financeiro de outro.
- Segredo (token da instância, chave da Anthropic, service role) ir para o navegador ou para o repositório.
- Uma foto qualquer (cardápio, conversa, meme) virar lançamento.

## Abordagens consideradas

1. **Estender o bot de atendimento** (`whatsapp-webhook`, uma instância por restaurante) para também ler grupos. Descartada: o financeiro é um número da Aprile, não do restaurante; misturar os dois arrisca o bot de atendimento responder num grupo, e as instâncias dos restaurantes nem existem ainda para todos.
2. **Nova Edge Function `fin-bot-webhook` para um número próprio da Aprile**, com um grupo por restaurante. **Escolhida [decisão Aprile/Claude]**: é o que o desenho do financeiro descreve ("um número de WhatsApp da Aprile"), uma instância só para operar, e reaproveita o parser e o cliente da uazapi.
3. **Encaminhar para um e-mail ou um formulário** em vez de WhatsApp. Descartada: muda o hábito da equipe, que já usa o grupo.

## Como funciona

### Número e instância

Um número de WhatsApp da Aprile, numa instância uazapi própria. Variáveis da função: `UAZAPI_BASE_URL` (a mesma), `FIN_BOT_INSTANCE_TOKEN`, `FIN_BOT_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY`, `FIN_BOT_MODEL` (padrão `claude-sonnet-5-5`), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. O webhook da instância aponta para `fin-bot-webhook?k=<FIN_BOT_WEBHOOK_SECRET>`; sem o segredo certo responde 401.

**[decisão Aprile/Claude]** Modelo padrão Sonnet, não Haiku: o volume é pequeno (dezenas de fotos por dia) e errar um dígito de valor custa mais que a diferença de preço. Trocável pela variável.

### Grupos ↔ restaurantes

Tabela `fin_bot_groups`: `group_jid` (chave), `name`, `restaurant_id` (nulo até ligar), `active`, `created_at`, `linked_at`.

- Quando chega a primeira mensagem de um grupo desconhecido, o bot registra o grupo (com o nome, quando a uazapi manda) e não processa nada.
- A Aprile (papel `suporte`) liga o grupo a um restaurante em Financeiro → Configurar, seção "Grupo do WhatsApp": lista os grupos não ligados e um botão "Ligar a este restaurante". Também pode desligar.
- Um grupo pertence a no máximo um restaurante; um restaurante pode ter mais de um grupo.
- Só `suporte` vê e mexe nessa tabela (a dona não vê os grupos dos outros restaurantes). **[decisão Aprile/Claude]**

### O que o bot lê

Mensagens de grupo ligado e ativo, que não são do próprio número:

- **Imagem** (jpeg/png/webp, até 5 MB) e **documento PDF** (até 10 MB): sempre vão para a leitura. A legenda vai junto como dica ("pago no pix", "vence dia 15").
- **Texto** com cara de pagamento: tem um valor em dinheiro (`R$`, ou número com vírgula e duas casas) **e** uma palavra de pagamento (pago, paguei, pix, boleto, vence, nota, NF, transferência, depósito, recebido, entrada). Senão é conversa e é ignorado sem registro.
- Todo o resto (áudio, vídeo, figurinha, documento que não é PDF) é ignorado sem registro.

### Leitura (Claude)

Uma chamada por mensagem, com a imagem ou o PDF como conteúdo e uma ferramenta de saída obrigatória (`tool_choice` forçado) com:

| campo | tipo | observação |
|---|---|---|
| `e_financeiro` | bool | falso para foto que não é comprovante, boleto, nota ou recibo |
| `tipo` | `saida` \| `entrada` | entrada só quando o restaurante recebe (ex.: Pix recebido) |
| `valor_centavos` | inteiro > 0 | valor total pago ou a pagar |
| `data` | AAAA-MM-DD | data do pagamento, ou da emissão se não houver |
| `vencimento` | AAAA-MM-DD ou nulo | boletos e notas a prazo |
| `pago` | bool | comprovante = pago; boleto/nota sem comprovante = a pagar |
| `fornecedor` | texto ou nulo | nome de quem recebe (ou de quem paga, numa entrada) |
| `descricao` | texto curto | o que foi comprado, se der para ver |
| `forma` | `pix`, `dinheiro`, `boleto`, `cartao_pj`, `debito`, `transferencia` ou nulo | |

O prompt de sistema diz a data de hoje no fuso do restaurante (para datas sem ano) e que, na dúvida, deixe o campo nulo em vez de inventar. A saída é validada no código: valor inteiro positivo, datas válidas e não mais de 400 dias no passado nem 400 no futuro; o que falhar vira nulo, e sem valor válido a mensagem vira erro "não consegui ler o valor".

### O lançamento

`fin_entries` com:

- `status = 'a_conferir'`, `origin = 'bot'`, `created_by` nulo.
- `kind`, `amount_cents`, `supplier`, `description` (descrição lida; senão o fornecedor; senão "Comprovante do WhatsApp").
- `competence_on = data` lida (ou a data da mensagem, no fuso do restaurante); `due_on = vencimento`; `paid_on = data` se pago, senão nulo; `payment_method = forma`.
- `receipt_path` = arquivo salvo em `fin-comprovantes/<restaurant_id>/bot/<id-da-mensagem>.<ext>`. Mensagem só de texto fica sem comprovante.
- `account_id` sugerido: alias exato pelo fornecedor (`fin_account_aliases`), senão o histórico de lançamentos confirmados com o mesmo fornecedor, senão nulo. Nunca uma folha de sócio, nunca uma folha inativa, e só folha cujo tipo combine (`receita` só para entrada; as outras só para saída). **[decisão Aprile/Claude]**

**Conta vazia até a aprovação.** Hoje `account_id` é obrigatório. Passa a ser opcional enquanto o lançamento não está confirmado (`check (status <> 'confirmado' or account_id is not null)`). **[decisão Aprile/Claude]** A alternativa, uma folha "A classificar" no plano de contas, poluiria o plano e o DRE se alguém aprovasse sem trocar. Consequências que o plano precisa cobrir: `fin_is_partner_account(null)` é falso; as telas que mostram o nome da conta tratam nulo ("Sem conta"); aprovar exige conta.

**Mês fechado.** Se a competência cai num mês fechado, o insert é barrado (FIN01). O bot não força: registra a mensagem como erro "mês fechado" e ela aparece no Hub para alguém lançar à mão, se for o caso.

**Possível duplicado.** Antes de inserir, o bot procura no mesmo restaurante um lançamento não descartado com o mesmo valor e o mesmo tipo, com data a até 3 dias. Se achar, lança mesmo assim e marca o vínculo (`fin_bot_messages.duplicate_of`); o Hub mostra o aviso "Parece repetido de …" na fila. **[decisão Aprile/Claude]** Lançar e avisar, em vez de descartar sozinho: dois pagamentos iguais no mesmo dia existem (dois boletos do mesmo fornecedor).

### Registro das mensagens

Tabela `fin_bot_messages`: `id`, `external_id` (único — o reenvio do webhook não duplica), `group_jid`, `restaurant_id`, `sender_phone`, `sender_name`, `kind` (`imagem`, `pdf`, `texto`), `text` (legenda ou texto), `media_path`, `status` (`recebida`, `lancada`, `ignorada`, `erro`), `error` (texto curto em português para a tela), `entry_id`, `duplicate_of`, `created_at`, `processed_at`.

- `ignorada`: Claude disse que não é financeiro.
- `erro`: falha no download, na leitura, valor ilegível, mês fechado, arquivo grande demais.
- A mídia é salva antes da leitura, então o arquivo existe mesmo quando a leitura falha.

Quem vê: `fin_can_admin` do restaurante (dona e suporte). A gerente não vê. **[decisão Aprile/Claude]** — a fila de aprovação também é só da dona e da Aprile, como diz o desenho do financeiro.

### Retorno no grupo

Reação na própria mensagem, para não fazer barulho: ✅ quando virou lançamento, ❓ quando parecia comprovante mas deu erro. Ignorada não recebe reação. Se a reação falhar, só registra no log; o lançamento já foi feito.

### Ordem dentro da função

1. Valida o segredo; lê o corpo com `parseWebhook` estendido (que passa a devolver também `chatid`, tipo de mídia, mimetype e legenda).
2. Descarta: não é grupo, é do próprio número, é status. Grupo desconhecido → registra o grupo e para. Grupo não ligado ou inativo → para.
3. Filtra o tipo (seção "O que o bot lê"). Insere `fin_bot_messages` com `status = 'recebida'`; conflito no `external_id` → para (já processada).
4. Responde 200 logo e segue o trabalho em `EdgeRuntime.waitUntil`, para a uazapi não reenviar por demora.
5. Baixa a mídia pela uazapi, salva no bucket, lê com Claude, monta e insere o lançamento, checa duplicado, atualiza o registro, reage.

Qualquer exceção depois do passo 3 vira `status = 'erro'` com a mensagem; nunca fica `recebida` para sempre sem rastro. Uma mensagem presa em `recebida` por mais de 10 minutos aparece no Hub como erro "não terminou de processar".

### No Hub

**Fila "A conferir"** — nova tela Financeiro → Conferir, só para dona e suporte, com contador no menu.

- Lista os lançamentos `a_conferir` do restaurante, do mais antigo para o mais novo, com a foto (miniatura que abre grande; PDF abre em nova aba), quem mandou e quando, os campos lidos e o aviso de possível duplicado.
- Cada item abre o formulário de lançamento já existente (`Lancar`) em modo edição, com a foto ao lado no celular (foto em cima, campos embaixo).
- Botões: **Aprovar** (desabilitado sem conta; mostra "Escolha a conta"), **Descartar**.
- Abaixo, "Não lançados": mensagens com `erro` dos últimos 30 dias, com a foto, o motivo e "Lançar à mão" (abre `Lancar` vazio com o comprovante já anexado) ou "Dispensar" (marca como `ignorada`).

O Livro Caixa continua mostrando os `a_conferir` com o selo e o filtro, como hoje; o botão "Aprovar" de lá some para a gerente. Lançamento do bot que não está confirmado a gerente nem vê (RLS), nem o arquivo em `bot/`; ninguém do app grava em `bot/`.

**Aprovação no banco:** passar um lançamento de `a_conferir` para `confirmado` exige `fin_can_admin` do restaurante e conta preenchida; vale também para a função de aprovação já existente. Aprovar em mês fechado continua barrado (decisão do projeto 1).

**Configurar → Grupo do WhatsApp** (só suporte): grupos ligados a este restaurante (nome, desde quando, botão desligar) e grupos ainda sem restaurante (botão ligar).

## Segurança

- A função roda com service role, só no servidor; nenhum segredo vai para o app.
- `fin_bot_groups` e `fin_bot_messages` com RLS ligada: grupos só para suporte; mensagens só para `fin_can_admin` do restaurante; nenhuma escrita pelo app além de ligar/desligar grupo (suporte) e dispensar mensagem (admin), por funções `security definer` com `search_path = ''`.
- Os arquivos ficam no bucket privado já existente, sob a pasta do restaurante, então a política atual de comprovante já protege.
- O conteúdo das fotos é dado do cliente: não vai para log (o log guarda ids, status e o motivo do erro).

## Testes

- Parser: fixtures de webhook de grupo com imagem, PDF, texto, áudio, mensagem do próprio número.
- Filtro de texto com cara de pagamento: casos positivos e negativos.
- Validação da saída do Claude: valores e datas fora da faixa, campos faltando.
- Sugestão de conta: alias, histórico, nunca sócio, tipo que não combina, folha inativa.
- Função de ponta a ponta com uazapi e Anthropic falsos sobre PGlite: lança; reenvio não duplica; grupo desconhecido é registrado; não financeiro fica `ignorada`; mês fechado vira erro; duplicado é marcado; falha de download vira erro com reação ❓.
- Banco: conta nula só fora de `confirmado`; aprovar sem conta falha; gerente não aprova; gerente não vê `fin_bot_messages`; só suporte liga grupo.
- Telas: fila mostra e aprova; aprovar sem conta desabilitado; "Não lançados" lista os erros.

## O que fica para quem constrói

- O formato exato do webhook de grupo e das rotas de download e reação da uazapi v2 (`/message/download`, `/message/react`) é suposição até uma captura real; tudo isso fica isolado no módulo da uazapi, com fixtures, como no bot de atendimento.
- Nome dos arquivos e divisão em módulos, seguindo `supabase/functions/_shared/bot/`.
- O texto exato do prompt de leitura.

## Depende do dono

- Um número de WhatsApp da Aprile com instância uazapi, e o token dela nas variáveis da função.
- A chave da Anthropic nas variáveis da função.
- Adicionar o número aos grupos do financeiro de cada restaurante.
