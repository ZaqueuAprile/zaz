# Leitores das planilhas do Saipos — design

Data: 2026-12-12. Modo sem perguntas: as decisões marcadas *(decisão minha)* foram tomadas pela Aprile e podem ser revistas.

## Por que

Enquanto o Saipos não oferece API, a dona (ou o suporte Aprile) exporta planilhas do Saipos. O Hub precisa **ler e usar** esses dados:

- vendas do dia por forma de pagamento, para o DRE, o painel e o fluxo;
- taxa de serviço;
- quantidades vendidas por prato, para o Cardápio e a margem com a ficha técnica.

Hoje as vendas são digitadas dia a dia na tela Vendas, e as quantidades por prato só existem no histórico importado.

O design do Hub (2026-12-09, seção "Importações → Vendas do Saipos") já previa isso: a dona envia o arquivo na tela Vendas, e reimportar um período substitui, sem duplicar. O formato era desconhecido. Agora temos exportações de exemplo do Bossa Cucina (dezembro de 2026).

Respostas do Zaqueu: taxa de serviço **separada**; arquivos de exemplo do **Bossa Cucina**.

## Arquivos (formatos observados)

Todos são `.xlsx` com uma aba. Valores podem vir como texto (`'268.4'`) ou como número. Datas vêm como texto `dd/mm/aaaa` ou `dd/mm/aaaa hh:mm`.

1. **Vendas por forma de pagamento** (aba "Vendas por forma de pagamento").
   - Cabeçalho: `Forma de pagamento | Valor total dos pagamentos (R$) | Quantidade de pagamentos | % | Dia - 02/12/2026 | Dia - 03/12/2026 | …`.
   - Uma linha por forma (`Crédito`, `Débito`, `Pix`, `Fiado`, `Dinheiro`, …). Célula do dia vazia vale 0.
   - O dia é o **dia do pagamento**: o pedido vendido no dia 03 e fechado no dia 05 cai no dia 05.
   - Os valores **incluem a taxa de serviço**.
2. **Vendas por período** (aba "Vendas por período"): uma linha por pedido.
   - Colunas usadas: `Pedido` (Salão, Delivery, Balcão, Ficha…), `Data da venda` (`dd/mm/aaaa hh:mm`), `Está cancelado` (S/N), `Total` e `Total taxa de serviço`.
   - A soma de `Total` dos pedidos não cancelados é igual à soma do relatório de pagamentos no mesmo período. No exemplo, as duas dão R$ 11.868,61, que também é a "Receita com vendas" do DRE do Saipos.
3. **Itens vendidos** (aba "ItensVendidos").
   - Linha 2: `Data Inicial` e `Data Final` (`01/12/2026`, `31/12/2026`).
   - Seção `Itens | Quantidade | Valor Total | Percentual`: um prato por linha, até uma linha em branco seguida de `Opções`.
   - A seção "Opções" traz os complementos ("- Gelo e limão", "- Nada") e é ignorada.
   - Os nomes têm espaços sobrando (`'Coca cola zero '`).

*(Decisão minha)* Três relatórios não são lidos neste projeto:
- **"Itens consumidos":** custo por ingrediente do estoque do Saipos, sem a unidade. Haveria risco de preço por unidade trocada na ficha técnica.
- **O DRE do Saipos:** o Hub calcula o seu.
- **O relatório fiscal por CNPJ:** repete as vendas.

## Objetivo

Na tela **Vendas**, um botão **"Importar do Saipos"** recebe um ou mais arquivos. O Hub:

- reconhece cada arquivo pelo cabeçalho;
- mostra uma **prévia** com período, totais, taxa, pratos e avisos;
- grava ao confirmar.

Cada tipo de arquivo pode ser importado sozinho ou junto com os outros.

## Não objetivos

- API do Saipos. Ela substitui isto depois, sem mudar os painéis.
- csv e outros relatórios do Saipos.
- Custo de ingredientes do Saipos.
- Descobrir de qual restaurante é o arquivo. Os arquivos não trazem CNPJ nem nome da loja preenchido, então a prévia mostra **em destaque o restaurante onde vai gravar**.

## Não pode acontecer

- Vendas ou quantidades duplicadas ao reimportar o mesmo período, ou períodos que se sobrepõem.
- Pedido cancelado contando como venda, taxa ou pedido.
- Taxa de serviço contada como receita líquida do restaurante.
- Gravar metade de um arquivo: cada arquivo grava tudo ou nada.
- Apagar sem aviso vendas digitadas à mão, ou o histórico importado da planilha.
- Gravar num mês fechado.
- Arquivo de outro formato gravando lixo: formato não reconhecido dá erro claro e nada é gravado.

## Como funciona

### Quem

Dona e suporte (`fin_can_admin`), como nas demais importações. O gerente não vê o botão, e as funções recusam com 42501.

### Leitura no navegador

- O xlsx é lido no navegador com **exceljs**, carregado sob demanda via `import()`.
  - O exceljs hoje é devDependency na raiz; passa a ser dependency, porque o app o empacota.
- Os leitores são funções puras em `aprile/app/src/fin/saipos/`.
  - **Nenhuma planilha real de cliente entra no repositório.** Os testes montam planilhas sintéticas com exceljs, no mesmo formato.
- Cada arquivo é reconhecido pelo cabeçalho:
  - **pagamentos:** a primeira célula é `Forma de pagamento` e há colunas `Dia - dd/mm/aaaa`;
  - **período:** há as colunas `Pedido`, `Data da venda` e `Está cancelado`;
  - **itens:** a primeira célula é `Data Inicial:` e há a seção `Itens`.
- O valor de cada célula é convertido para centavos e arredondado uma única vez.

### Tabela nova: pedidos do Saipos por dia

`fin_saipos_pedidos` guarda o que sai do arquivo "Vendas por período", somado por **dia de venda** e **origem**. Só entram pedidos não cancelados.

- **Colunas:**
  - restaurante;
  - dia;
  - `channel` (mesma lista de `fin_sales_daily`);
  - `total_cents`, com a taxa;
  - `taxa_cents`;
  - `pedidos`;
  - `import_id`.
- **Unicidade:** restaurante + dia + `channel`.
- **Mapa de origem:**
  - Salão e Ficha → `salao`;
  - Delivery, Entrega e Retirada → `delivery`;
  - qualquer outro valor → `salao`, com aviso na prévia *(decisão minha)*.
- **Acesso:** RLS `fin_can_admin` para leitura; escrita só pela função de importação.

Esta tabela alimenta três coisas: a taxa de serviço, o número de pedidos e a repartição das vendas por origem.

### Arquivo "Vendas por período"

- **Período substituído:** do primeiro ao último dia de venda que aparece no arquivo.
- As linhas de `fin_saipos_pedidos` desses dias são apagadas e regravadas.
- Depois o Hub refaz o lançamento da taxa de cada mês tocado (ver abaixo).
- **Não mexe** em `fin_sales_daily` *(decisão minha)*. A origem das vendas já gravadas continua como estava. A prévia avisa: "Para repartir as vendas por origem, importe junto o arquivo de pagamentos". Na prática, a dona sempre exporta os dois juntos.

### Arquivo "Vendas por forma de pagamento" → `fin_sales_daily`

- **Formas:** Crédito→`credito`, Débito→`debito`, Pix→`pix`, Dinheiro→`dinheiro`, Fiado→`fiado`. A comparação ignora acento e maiúsculas.
  - Qualquer outra forma vai para `externa`, com aviso na prévia ("Forma 'X' gravada como Vendas externas") *(decisão minha)*.
  - Valor 0 não gera linha.
- **Período substituído:** do primeiro ao último dia das colunas `Dia - …`. Todas as linhas de `fin_sales_daily` desses dias são apagadas e regravadas, inclusive as `nao_informado` e as digitadas.
  - Se algum dia do período já tem vendas digitadas à mão (`import_id` nulo), a prévia lista esses dias.
  - Nesse caso, só grava com a caixa "Substituir as vendas digitadas destes dias" marcada *(decisão minha)*.
- **Origem (`channel`):**
  - A proporção entre origens sai de `fin_saipos_pedidos`: a soma de `total_cents` por origem nos dias do período do arquivo de pagamentos. Se o arquivo de período vier junto, ele é gravado primeiro, na mesma operação.
  - Cada forma de cada dia é repartida entre as origens nessa proporção, sempre a mesma em todos os dias *(decisão minha)*. Os dois relatórios não usam o mesmo dia (pagamento × venda), então uma repartição dia a dia inventaria diferenças.
  - **Arredondamento:** maior resto. O total de cada forma em cada dia fica exato.
  - Sem pedidos gravados no período, tudo vai para `salao`, com aviso na prévia *(decisão minha)*.
- **`orders`:** fica nulo nas linhas importadas. O número de pedidos vem de `fin_saipos_pedidos`.
  - A consulta `fin_sales_days`, que alimenta o DRE e o painel, passa a somar `fin_saipos_pedidos.pedidos` no dia e na origem, numa linha de 0 centavos. Assim a contagem mensal (`fin/dados.ts`) inclui os pedidos do Saipos sem mudar o app.
  - *(Decisão minha:* pedido é contado pelo dia da venda, que é o que interessa ao ticket médio.)
- **Pagamentos importado sozinho de novo:** refaz as vendas dos dias, e a origem é recalculada a partir de `fin_saipos_pedidos`, que continua gravada. Nada se perde.

### Taxa de serviço (separada)

O plano de contas já tem a dedução **"Serviço 10%"**.

- As vendas continuam com o valor pago pelo cliente. É a receita bruta, que inclui a taxa e bate com o caixa e com o DRE do Saipos.
- Para cada mês tocado pelo arquivo de período, o Hub apaga e recria **um lançamento de saída** na folha "Serviço 10%":
  - **valor:** soma de `taxa_cents` de `fin_saipos_pedidos` no mês inteiro, de modo que importar o mês em partes dá a soma certa;
  - **competência:** último dia do mês;
  - **vencimento:** dia 5 do mês seguinte;
  - **pagamento (`paid_on`):** nulo;
  - **descrição:** "Taxa de serviço — Saipos";
  - **origem e status:** `importacao`, com o `import_id`, status `confirmado`.
  - *(Decisão minha)* A taxa entra pelo caixa junto com o pagamento do cliente. O repasse aos garçons é uma saída real de caixa, então o lançamento aparece como **conta a pagar**. A dona marca como pago quando repassar.
  - O lançamento do mês é identificado por: folha "Serviço 10%" + origem `importacao` + descrição "Taxa de serviço — Saipos" + competência no mês.
- **Se o lançamento anterior já foi marcado como pago:**
  - o Hub atualiza só o valor e mantém a data de pagamento *(decisão minha)*;
  - a prévia avisa: "A taxa de [mês] já foi marcada como paga; o valor muda de X para Y".
- **Sem taxa no mês** (soma 0): o lançamento é apagado.
- **Outros lançamentos de "Serviço 10%" no mês** (manuais, do histórico ou do bot): a prévia mostra um aviso com o total deles, porque podem duplicar a dedução. Não bloqueia a importação *(decisão minha)*.
- **Sem o arquivo de período:** a taxa não muda, e a prévia avisa.

### Itens vendidos → `menu_sales`

- **Período:** `Data Inicial`..`Data Final` do arquivo.
- **Casamento do nome** com `menu_items`. O nome é normalizado: sem acento, minúsculo, espaços simples, sem espaço nas pontas.
  1. Primeiro, pelo apelido em `menu_aliases`, tabela nova: restaurante + nome normalizado → prato, com RLS `fin_can_admin`.
  2. Senão, por `menu_items.name` normalizado, quando for único entre os pratos ativos.
- **Prato não encontrado:** aparece na prévia com duas opções *(decisão minha)*.
  - **"Criar prato"**, o padrão: categoria "Saipos", preço = valor ÷ quantidade arredondado, `since` = início do período.
  - **"É o prato…"**: a dona escolhe um prato existente, e o Hub grava o apelido.
- **Gravação:** `menu_sales` recebe prato, início, fim, quantidade, valor em centavos e `import_id`. Linhas com o mesmo prato depois do casamento são somadas.
- **Reimportação:**
  - Apaga as `menu_sales` do restaurante vindas de **importações de itens do Saipos** (`fin_imports.kind = 'saipos_itens'`) cujo período está **contido** no novo período.
  - Recusa, e lista os conflitos, se houver qualquer outra `menu_sales` que **cruze** o novo período: histórico da planilha, digitada, ou Saipos que cruza só parcialmente *(decisão minha)*. Somar períodos sobrepostos duplicaria quantidades.

### Importações e meses fechados

- `fin_imports.kind` ganha três valores: `saipos_pagamentos`, `saipos_periodo` e `saipos_itens`. O check da coluna é alterado.
- Cada arquivo gera uma linha em `fin_imports` com nome do arquivo, período, linhas lidas e linhas gravadas.
- **Mês fechado:** a importação é recusada e a mensagem lista os meses, se qualquer um destes meses estiver fechado:
  - os meses dos dias de pagamento do arquivo de pagamentos;
  - os meses dos dias de venda do arquivo de período (eles são os meses cujo lançamento de taxa é refeito).
- `menu_sales` não depende de mês fechado, como hoje.

### Gravação atômica

Três funções `security definer`, com `set search_path = ''` e checagem `fin_can_admin(rid)`. Cada uma roda numa transação: um arquivo grava tudo ou nada.

- **`fin_saipos_periodo(rid, p jsonb)`:** grava `fin_saipos_pedidos` e o lançamento da taxa.
- **`fin_saipos_pagamentos(rid, p jsonb, substituir_digitadas boolean)`:** grava `fin_sales_daily`, com a repartição por origem feita **no banco**, a partir de `fin_saipos_pedidos`.
- **`fin_saipos_itens(rid, p jsonb)`:** grava pratos novos, apelidos e `menu_sales`.

Regras comuns:
- Cada função valida o payload: datas, formas, canais, inteiros não negativos, sem dia ou prato repetido.
- Quando os arquivos vêm juntos, o app chama primeiro a de período, depois a de pagamentos, depois a de itens. Se uma falha, as anteriores ficam gravadas, e a mensagem diz qual arquivo não entrou.
- **Leitura da prévia:** uma função `fin_saipos_previa(rid, p jsonb)`, também admin, devolve para o app:
  - os dias com vendas digitadas;
  - os meses fechados;
  - os lançamentos de "Serviço 10%" no mês;
  - o estado da taxa já paga;
  - os conflitos de `menu_sales`;
  - o casamento dos pratos.

  Assim a prévia mostra os bloqueios antes de gravar. As funções de gravação revalidam tudo.

### Tela

Em **Vendas**, acima do formulário do dia, só para dona e suporte:

```
[Importar do Saipos]  (escolher um ou mais .xlsx)

Prévia — grava em: BOSSA CUCINA SBM
Vendas por período  02/12 a 07/12/2026 — 28 pedidos (5 cancelados fora)
  Salão 11.868,61 · Taxa de serviço (Serviço 10%, a pagar): dez/2026 1.089,83
Vendas por forma de pagamento  02/12 a 07/12/2026
  Crédito 10.467,51 · Débito 679,40 · Pix 566,30 · Fiado 155,40 · Dinheiro 0,00   Total 11.868,61
  ⚠ 03/12 e 04/12 têm vendas digitadas — [ ] Substituir as vendas digitadas destes dias
Itens vendidos  01/12 a 31/12/2026 — 57 pratos, 4 novos
  Coca cola zero → [Criar prato ▾ | É o prato… ]
[Gravar]  [Cancelar]
```

- **Depois de gravar:** "Importado: N dias de vendas, M pratos". Os painéis recarregam.
- **Erros:** mensagem clara em português para arquivo não reconhecido, mês fechado, conflito de período de itens, sem permissão e falha de rede (com o nome do arquivo que não entrou).
- **Largura:** a tela precisa caber em 360px.

## O que fica para o construtor

- Nomes internos de componentes e tipos, e o layout fino da prévia.
- Testes de banco (PGlite) para as funções:
  - substituição;
  - cancelados;
  - digitadas com e sem a caixa marcada;
  - mês fechado;
  - gerente recusado;
  - restaurante alheio;
  - repartição exata por forma;
  - taxa do mês em duas importações parciais;
  - taxa já paga;
  - conflito de itens com o histórico;
  - apelido de prato.
- Testes dos leitores com planilhas sintéticas.

## Ordem de publicação

1. Migration.
2. App: o build e a publicação no GitHub Pages acontecem no merge.
