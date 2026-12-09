# Leitores das planilhas do Saipos — design

Data: 2026-12-12. Modo sem perguntas: as decisões marcadas *(decisão minha)* foram tomadas pela Aprile e podem ser revistas.

## Por que

Enquanto o Saipos não oferece API, a dona (ou o suporte Aprile) exporta planilhas do Saipos e o Hub precisa **ler e usar** esses dados: vendas do dia por forma de pagamento (DRE, painel, fluxo), taxa de serviço e quantidades vendidas por prato (Cardápio, margem com a ficha técnica). Hoje as vendas são digitadas dia a dia na tela Vendas, e as quantidades por prato só existem no histórico importado.

O design do Hub (2026-12-09, seção "Importações → Vendas do Saipos") já previa isso: a dona envia o arquivo na tela Vendas; reimportar um período substitui, sem duplicar; o formato era desconhecido. Agora temos exportações de exemplo do Bossa Cucina (dezembro de 2026).

## Arquivos (formatos observados)

Todos são `.xlsx` com uma aba. Valores podem vir como texto (`'268.4'`) ou número; datas como texto `dd/mm/aaaa` ou `dd/mm/aaaa hh:mm`.

1. **Vendas por forma de pagamento** (aba "Vendas por forma de pagamento").
   - Cabeçalho: `Forma de pagamento | Valor total dos pagamentos (R$) | Quantidade de pagamentos | % | Dia - 02/12/2026 | Dia - 03/12/2026 | …`.
   - Uma linha por forma (`Crédito`, `Débito`, `Pix`, `Fiado`, `Dinheiro`, …); célula do dia vazia = 0.
   - O dia é o **dia do pagamento** (o pedido vendido dia 03 e fechado dia 05 cai no dia 05).
   - Os valores **incluem a taxa de serviço**. Total do exemplo = R$ 11.868,61, igual ao "Receita com vendas" do DRE do Saipos.
2. **Vendas por período** (aba "Vendas por período"): uma linha por pedido.
   - Colunas usadas: `Pedido` (Salão, Delivery, Balcão, Ficha…), `Data da venda` (`dd/mm/aaaa hh:mm`), `Está cancelado` (S/N), `Total`, `Total taxa de serviço`.
   - Soma de `Total` dos não cancelados = soma do relatório de pagamentos no mesmo período (conferido no exemplo: 11.868,61).
3. **Itens vendidos** (aba "ItensVendidos").
   - Linha 2: `Data Inicial`, `Data Final` (`01/12/2026`, `31/12/2026`).
   - Seção `Itens | Quantidade | Valor Total | Percentual`, um prato por linha, até uma linha em branco seguida de `Opções`.
   - A seção "Opções" (complementos: "- Gelo e limão", "- Nada") é ignorada.
   - Nomes têm espaços sobrando (`'Coca cola zero '`).

Não lidos neste projeto *(decisão minha)*: "Itens consumidos" (custo por ingrediente do estoque do Saipos — unidades não informadas, risco de preço por unidade trocada na ficha técnica), o DRE do Saipos (o Hub calcula o seu) e o relatório fiscal por CNPJ (repete as vendas).

## Objetivo

Na tela **Vendas**, botão **"Importar do Saipos"**: a dona escolhe um ou mais arquivos. O Hub:

- reconhece cada arquivo pelo cabeçalho;
- mostra uma **prévia** (período, totais por forma, taxa de serviço, pratos, avisos);
- grava ao confirmar.

## Não objetivos

- API do Saipos (substitui isto depois, sem mudar painéis).
- Ler csv (o Saipos exporta xlsx) ou outros relatórios do Saipos.
- Importar custo de ingredientes do Saipos.
- Verificar automaticamente de qual restaurante é o arquivo: os arquivos não trazem CNPJ nem nome da loja preenchido. A prévia mostra **em destaque o restaurante para onde vai gravar**.

## Não pode acontecer (anti-objetivos)

- Vendas duplicadas ao reimportar o mesmo período ou períodos que se sobrepõem.
- Pedido cancelado contando como venda ou taxa.
- Taxa de serviço contada como receita líquida do restaurante.
- Gravar metade de um arquivo (tudo ou nada por arquivo).
- Apagar sem aviso vendas digitadas à mão.
- Arquivo de outro formato (ou aba errada) gravando lixo: formato não reconhecido = erro claro, nada gravado.

## Como funciona

### Quem

Dona e suporte (`fin_can_admin`), como as demais importações. Gerente não vê o botão; as funções recusam com 42501.

### Leitura (no navegador)

- O app lê o xlsx no navegador com **exceljs** (já é dependência do repositório), carregado sob demanda (`import()`), para não pesar no carregamento do app *(decisão minha)*.
- Leitores puros em `aprile/app/src/fin/saipos/`, testáveis com arquivos montados no teste. **Nenhuma planilha real de cliente entra no repositório.** Os testes montam planilhas sintéticas com o mesmo formato.
- Reconhecimento: pela primeira célula/cabeçalho (`Forma de pagamento`; `Pedido` + `Está cancelado`; `Data Inicial:` + seção `Itens`).

### Vendas: forma de pagamento → `fin_sales_daily`

- Mapa de formas: Crédito→`credito`, Débito→`debito`, Pix→`pix`, Dinheiro→`dinheiro`, Fiado→`fiado`. Sem acento e sem diferenciar maiúsculas.
- Qualquer outra forma (voucher, vale-refeição, iFood online, …) vai para `externa`, e a prévia avisa: "Forma 'X' gravada como Vendas externas" *(decisão minha: não travar a importação por uma forma nova)*.
- Valores em centavos, arredondados por célula. Valor 0 não gera linha.
- **Origem (`channel`):** o relatório de pagamentos não traz origem.
  - Se o arquivo "Vendas por período" vier junto, a origem de cada dia sai dele: soma de `Total` dos não cancelados por dia e por tipo de pedido (Salão→`salao`; Delivery, Retirada, Entrega→`delivery`; outros→`salao` com aviso).
  - As formas do dia são repartidas entre as origens pela mesma regra de `repartir()` da tela Vendas, que mantém exatos os totais por forma e por origem.
  - Como os dias dos dois relatórios podem diferir (pagamento × venda), a repartição usa a **proporção de origens do período inteiro** quando o dia não bate *(decisão minha)*.
  - Sem o arquivo de período, a origem é `salao` *(decisão minha: os dois restaurantes são majoritariamente salão; a prévia avisa)*.
- **Pedidos (`orders`):** número de pedidos não cancelados do arquivo de período, por dia de venda e origem. Fica nulo sem o arquivo de período.
- **Período substituído:** do primeiro ao último dia das colunas `Dia - …` do arquivo. Todas as linhas de `fin_sales_daily` desses dias são apagadas e regravadas, inclusive as `nao_informado` e as digitadas.
- Se algum dia do período já tem vendas digitadas à mão (`import_id` nulo), a prévia lista os dias e pede confirmação explícita ("Substituir as vendas digitadas destes dias") *(decisão minha)*.
- Mês fechado: se algum dia cair num mês fechado (`fin_months` fechado), a importação é recusada com a lista dos meses, como no resto do Hub.

### Taxa de serviço (separada)

Resposta do Zaqueu: **separada**. No plano de contas a taxa já existe como **dedução "Serviço 10%"**, então:

- As vendas continuam com o valor pago pelo cliente (receita bruta, com a taxa). É o que bate com o caixa e com o DRE do Saipos.
- Para cada **mês** do período, o Hub grava (ou substitui) **um lançamento de saída** na folha "Serviço 10%":
  - valor = soma da taxa de serviço do mês (ver abaixo);
  - descrição "Taxa de serviço — Saipos";
  - origem `importacao`, `import_id` da importação, status `confirmado`, pago na mesma data;
  - *(decisão minha: um lançamento por mês, pago na competência. Não aparece como conta a pagar; o repasse aos garçons é tratado como fora do caixa da empresa.)*
- A taxa por dia de venda fica em uma tabela nova, `fin_sales_service_daily` (restaurante, dia, valor em centavos, pedidos, import_id, único por restaurante+dia). Ela é substituída por dia, como as vendas *(decisão minha)*.
- Depois de gravar, para cada mês tocado pelo período, o lançamento "Taxa de serviço — Saipos" daquele mês é apagado e recriado com a soma de `fin_sales_service_daily` do mês inteiro. Assim, importar dezembro em duas partes dá um único lançamento com a soma certa.
  - O lançamento é identificado por: folha "Serviço 10%", origem `importacao`, descrição "Taxa de serviço — Saipos" e competência dentro do mês.
  - A competência é o último dia do mês.
- O dia da taxa é o **dia da venda**. O dia das vendas por forma é o **dia do pagamento**, porque são relatórios diferentes. O período apagado na tabela de taxa é o do arquivo "Vendas por período" (primeiro ao último dia de venda que aparece nele).
- Sem o arquivo "Vendas por período", a taxa não é gravada, e a prévia avisa que a receita líquida fica maior até ele ser importado.

### Itens vendidos → `menu_sales`

- Período = `Data Inicial`..`Data Final` do arquivo.
- Casamento do nome com `menu_items`, por nome normalizado (sem acento, minúsculo, espaços simples, sem pontas):
  1. pelo apelido gravado em `menu_aliases` (nova tabela: restaurante, nome normalizado → prato);
  2. senão, por `menu_items.name` normalizado, se for único.
- Pratos não encontrados aparecem na prévia com duas opções:
  - **"Criar prato"** (padrão), com categoria "Saipos", preço = valor ÷ quantidade arredondado e `since` = início do período;
  - **"É o prato…"**, que escolhe um prato existente e grava o apelido.
  - *(decisão minha)*
- Gravação: `menu_sales` (prato, início, fim, quantidade, valor em centavos, import_id). Linhas com o mesmo nome normalizado são somadas.
- Reimportar: apaga as `menu_sales` do restaurante cujo período está **contido** no novo período e grava as novas.
  - Se houver uma importação anterior que **cruza parcialmente** o novo período, recusa e lista o período em conflito *(decisão minha)*: somar períodos parcialmente sobrepostos duplicaria quantidades.

### Gravação atômica

- Duas funções `security definer`, `set search_path = ''`, com checagem `fin_can_admin(rid)`:
  - `fin_importar_vendas_saipos(rid, payload jsonb)` grava `fin_imports` (kind `vendas`), `fin_sales_daily`, `fin_sales_service_daily` e o lançamento da taxa;
  - `fin_importar_itens_saipos(rid, payload jsonb)` grava `fin_imports` (kind `cardapio`), pratos novos, apelidos e `menu_sales`.
- Cada função valida o payload: datas, formas e canais permitidos, valores inteiros, sem dia repetido.
- Cada função roda numa transação só: um arquivo grava tudo ou nada.
- `fin_imports` guarda o nome do arquivo, o período, as linhas lidas e as linhas gravadas.

### Tela

Em **Vendas**, acima do formulário do dia, para dona e suporte:

```
[Importar do Saipos]  (escolher arquivos .xlsx)

Prévia — grava em: BOSSA CUCINA SBM
Vendas por forma de pagamento  02/12 a 07/12/2026
  Crédito 10.467,51 · Débito 679,40 · Pix 566,30 · Fiado 155,40 · Dinheiro 0,00   Total 11.868,61
  Taxa de serviço (dedução "Serviço 10%"): 1.089,83   · 28 pedidos
  ⚠ 03/12 e 04/12 têm vendas digitadas — [ ] Substituir as vendas digitadas destes dias
Itens vendidos  01/12 a 31/12/2026  — 57 pratos, 4 novos
  Água sem gás → Água sem gás ✓
  Coca cola zero → [Criar prato ▾ | É o prato… ]
[Gravar]  [Cancelar]
```

Depois de gravar: "Importado: N dias de vendas, M pratos." Os painéis recarregam.

Erros com mensagem clara em português:
- arquivo não reconhecido;
- mês fechado;
- período de itens em conflito;
- sem permissão.

## O que fica para o construtor

- Nomes internos de componentes e tipos; layout fino da prévia (precisa caber em 360px).
- Testes de banco (PGlite) para as duas funções: substituição, cancelados, digitadas, mês fechado, gerente recusado, restaurante alheio, conflito parcial.
- Testes dos leitores com planilhas sintéticas montadas via exceljs.

## Ordem de publicação

1. Migration.
2. App (o build e a publicação do GitHub Pages acontecem no merge).
