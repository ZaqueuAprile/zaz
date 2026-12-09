# Hub Aprile: Financeiro (base, painéis e histórico)

Data: 09/12/2026. Projeto 1 de 4 do módulo de relatórios, pedido pelo Zaqueu na conversa de 08–09/12/2026.

## Para que serve

As donas dos dois restaurantes clientes (Seu Beira Mar e Bossa Cucina) controlam hoje o financeiro em planilhas:
- um livro caixa;
- um mapa de faturamento;
- um resumo do fluxo;
- um DRE mensal;
- metas.

Elas preenchem tudo à mão, as fórmulas quebram (`#REF!`, `#DIV/0!`) e um lançamento no mês errado distorce o resultado. Um exemplo é o CMV de 108% num mês.

O Hub passa a ser o lugar desse financeiro:
- **A dona lança** no celular o que não vem de outro lugar.
- **As vendas** chegam pela planilha exportada do Saipos.
- **Os painéis se montam sozinhos**, no formato que ela já conhece.

A Aprile vende isso como serviço. A importação do histórico e a conferência dos lançamentos (projeto 2) fazem parte dele.

## Sequência do módulo (só o projeto 1 é desenhado aqui)

1. **Base financeira e histórico** (este documento).
2. **Bot de notinhas da Aprile.**
   - Um número de WhatsApp da Aprile lê as fotos postadas no grupo de financeiro de cada restaurante.
   - Ele cria lançamentos "a conferir", que a dona ou a Aprile aprovam no Hub.
3. **Notas fiscais de compra da SEFAZ**, por certificado A1, ou pelo envio do XML enquanto o certificado não chega.
4. **Extras.**
   - Cardápio NFC cruzado com as vendas.
   - Reputação.
   - Calendário de temporada.
   - Open Finance.
   - Ficha técnica por ingrediente (o custo por prato já entra no projeto 1).

O projeto 1 já deixa os campos que os projetos 2 e 3 vão usar: origem do lançamento, situação "a conferir" e comprovante anexo.

## Metas

- **O livro caixa no Hub.** Entradas e saídas com:
  - data;
  - descrição;
  - valor;
  - forma de pagamento;
  - situação (pago ou a pagar, com vencimento);
  - conta do plano de contas;
  - comprovante opcional.
  Lançar uma saída comum leva menos de 20 segundos no celular.
- **O plano de contas** é o mesmo das planilhas das donas (a estrutura do "DRE MENSAL", listada abaixo). Cada restaurante pode esconder as contas que não usa e renomear as folhas.
- **Painéis que se calculam sozinhos.** Os mesmos das planilhas, sem fórmula para quebrar:
  - mapa de faturamento;
  - fluxo de caixa realizado e previsto;
  - DRE mensal com indicadores e comparativos;
  - metas contra o realizado.
- **Vendas diárias importadas** da planilha exportada do Saipos. Enquanto a importação de um formato não existe, há uma tela simples de vendas do dia, que é o que a dona faz hoje.
- **Histórico importado.** O Seu Beira Mar tem 2026 inteiro (janeiro a maio só em totais do mês, lançamento a lançamento desde 24/06/2026) e o Bossa Cucina desde setembro de 2026. O DRE já abre com o ano corrente e os comparativos de mês a mês.
- **Classificações que aprendem.**
  - Cada nome usado nas planilhas ou no lançamento ("Bebodas alcoólicas", "Hortifruit e hortaliça bar") fica ligado a uma conta.
  - O Hub sugere a conta pelo nome do fornecedor ou pela descrição, com base nos lançamentos anteriores do mesmo restaurante.

- **Conta dos sócios.** Aportes, empréstimos, devoluções, consumo ("notinhas") e pró-labore de cada sócio, com o saldo de cada um por mês.
- **Engenharia de cardápio.** Preço, custo, margem e popularidade de cada prato, com a classificação na matriz (estrela, burro de carga, quebra-cabeça, cão).

## Fora deste projeto

- **Leitura de fotos pelo WhatsApp** (projeto 2). Aqui só o anexo manual de comprovante.
- **Notas da SEFAZ** (projeto 3).
- **Orçamento e previsão (forecast) por mês.** As planilhas têm a área, mas ela está vazia.
- **Ficha técnica por ingrediente** (receita, rendimento, preço de cada insumo). Aqui o custo de cada prato é um número só, como na planilha dela.
- **Conciliação bancária.**
- **Emissão de nota fiscal**, ou qualquer coisa fiscal ou contábil oficial. Isto é gerencial. O contador continua com o fiscal.

## O que seria fracasso, mesmo funcionando

- O DRE do Hub de um mês importado não bate com o da planilha dela, e ninguém consegue explicar a diferença.
- Perder ou misturar as classificações dela, e ela não reconhecer o próprio DRE.
- Atendente, cozinha ou gerente (sem permissão) verem pró-labore, folha ou lucro.
- Lançar dar mais trabalho que a planilha.
- Um lançamento "a conferir" entrar no DRE antes de aprovado.

## Quem vê

- **Dona e Suporte Aprile:** tudo, incluindo lançar, editar, importar e configurar o plano de contas e as metas.
- **Gerente:** nada do financeiro por padrão. A dona pode liberar por restaurante. Liberado, a gerente lança e vê os painéis, mas não altera o plano de contas, as metas nem a configuração, e não fecha mês. Mesmo liberada, a gerente não vê pró-labore (decidido pelo dono). *Decisão minha:* o DRE da gerente é calculado sem a retirada dos sócios. Fixas e resultado saem sem essa linha, e o resultado se chama "resultado antes da retirada dos sócios". Assim o pró-labore não aparece nem por subtração.
- **Atendente e Cozinha:** nada.

No app, a nova ação é `ver_financeiro`, e a aba "Financeiro" entra em `MODULOS_ATIVOS`. A regra vale também no banco, por RLS.

## Plano de contas

São três níveis, iguais à planilha: **grupo do DRE → conta → folha**. Os lançamentos sempre apontam para uma folha.

| Grupo do DRE (sinal) | Contas e folhas (vindas das planilhas) |
|---|---|
| Receita bruta (+) | Vendas, por forma de pagamento: dinheiro, Pix/transferência, débito, crédito, vendas externas (eventos), vendas do fiado. A origem (salão, delivery, eventos, dark kitchen, couvert arrecadado) é uma segunda quebra das mesmas vendas, só informativa, como na planilha. |
| Deduções (−) | Serviço 10%, cortesias, consumo dos sócios, permuta |
| CMV (−) | **CMV comida:** carnes e frango, peixes e frutos do mar, hortifruti cozinha, estoque refrigerado, estoque seco, insumos. **CMV bebidas:** alcoólicas, não alcoólicas, hortifruti bar, gelo. **Embalagens de venda:** embalagens, descartáveis de venda. |
| CMO eventual (−) | Diaristas, couvert e bandas, refeições das bandas, entregadores |
| Tarifas de cartão (−) | Taxa de crédito, débito e Pix; antecipação |
| Impostos sobre venda (−) | Simples Nacional, ICMS |
| Despesas fixas (−) | **Ocupação:** aluguel, IPTU, outros impostos e taxas. **Utilidades:** luz, água, telefone, gás. **Administrativas:** escritório, sistema (Saipos), internet, seguro, viagens, aluguel de equipamentos, fretes, assinaturas, veículos, limpeza, alvarás, descartáveis gerais, outras. **Marketing:** agência e anúncios, cortesia de marketing, impressões, comissões. **Manutenção:** utensílios, equipamentos, preventiva e prédio. **Terceirizados:** contabilidade, consultoria, lavanderia, segurança, lixo, dedetização, advocacia, nutricionista. |
| Pessoal / CMO (−) | Salários, vale-transporte, DARF, FGTS, salário-família, extras (A.N., H.E., DST), férias, 13º, provisão de 13º e férias, admissão e demissão, rescisão, medicina do trabalho, refeição dos funcionários, gratificação, retenções, alimentação de diretores, cursos, uniformes |
| Retirada dos sócios (−) | Pró-labore (uma folha por sócio, criada em Configurar) |
| Despesas financeiras (−) | Juros, IOF, tarifas e anuidades |
| Não operacional (fora do lucro operacional) | Investimentos (mobiliário e louças, eletrônicos, consultoria e treinamento, obras, equipamentos), empréstimos (entrada e pagamento), aportes, parcelamento de impostos, distribuição de lucro |

- **Grupos e o DRE.** Na tabela, pessoal, retirada dos sócios e despesas financeiras aparecem à parte para facilitar a leitura, mas no DRE somam dentro das despesas fixas (ver "Estrutura do DRE").
- **Plano-padrão.** O plano é semeado a partir da união das duas planilhas. Cada restaurante recebe uma cópia, que pode ajustar.
- **Juros de boleto.** Nas planilhas, os juros aparecem como linhas separadas ("Juros pagamento boleto X"). Eles ficam na folha "Juros" das despesas financeiras.
- **Formas de pagamento** das saídas: Pix, dinheiro, boleto, cartão PJ, débito, transferência. Nas planilhas aparecem as letras P, D, B e C. P = Pix, D = dinheiro, B = boleto, C = cartão PJ (confirmado pelo dono).
- **Lojinha.** O Seu Beira Mar tem vendas e compras da lojinha. *Decisão minha:* "lojinha" é mais uma origem das vendas, e as compras dela vão para uma folha "Lojinha" dentro do CMV.

## Estrutura do DRE

É a mesma conta da aba "DRE " da planilha do Bossa Cucina, lida fórmula a fórmula. Os `#REF!` da planilha ficam de fora. Todo % é sobre a receita líquida.

1. **Receita bruta** = soma das vendas por forma de pagamento (inclui o fiado vendido no mês).
2. **Deduções** = serviço 10% + cortesias + consumo dos sócios + permuta.
3. **Receita líquida** = receita bruta − deduções. É a base de todos os %.
4. **Custos variáveis** = CMV (comida + bebidas + embalagens de venda) + CMO eventual + tarifas de cartão + impostos sobre venda.
5. **Margem de contribuição** = receita líquida − custos variáveis.
6. **Despesas fixas** = ocupação + utilidades + administrativas + marketing + manutenção + terceirizados + pessoal (CMO) + retirada dos sócios + despesas financeiras. Pessoal, pró-labore e financeiras ficam dentro das fixas, como na planilha.
7. **Total de gastos operacionais** = custos variáveis + despesas fixas.
8. **Resultado operacional** = margem de contribuição − despesas fixas. A meta "lucro líquido" (10–15%) é comparada com o % desta linha.
9. **Abaixo do resultado, fora dele** ("Informações extra ao DRE" da planilha): gastos não operacionais, investimentos, empréstimos e parcelamentos, aportes, distribuição de lucro, e **saldo = resultado operacional − todo o grupo não operacional** (gastos não operacionais e saídas fora do lucro, inclusive distribuição aos sócios e empréstimos), como na fórmula da planilha do Seu Beira Mar. Decisão do dono em 09/12/2026.

## Regras de cálculo

- **Competência e caixa.**
  - Cada lançamento tem **data do fato** (competência), **vencimento** (se a pagar) e **data de pagamento** (se pago). Ao lançar algo já pago, as três são a mesma data por padrão.
  - **O DRE usa a competência. O fluxo de caixa usa o pagamento ou o vencimento.**
  - No histórico importado, a competência é a data da linha do livro caixa, porque é assim que a planilha dela calculava.
- **CMV.** É a soma das compras do mês nas folhas de CMV, por competência. É o método dela, por compras e não por ficha técnica. Na tela, aparece como "CMV (compras do mês)".
- **Receita.**
  - Vem das **vendas diárias** (importadas do Saipos ou digitadas), quebradas por forma de pagamento e por origem (salão, delivery, eventos, couvert).
  - Uma linha "VENDAS" do livro caixa histórico vira venda diária, sem forma de pagamento quando a planilha não a tiver ("não informado").
  - As entradas de evento lançadas no livro caixa contam como receita de eventos.
- **Um caixa só.** *Decisão minha:* na v1 há um único saldo, como na planilha dela (que também tem um saldo corrido só). Contas bancárias separadas ficam para a conciliação, fora deste projeto.
- **Vendas no caixa.** *Decisão minha:* as vendas do dia entram no fluxo de caixa no próprio dia da venda, todas as formas menos o fiado. É o que a planilha faz com as linhas "VENDAS", e assim o saldo do Hub bate com o histórico. As taxas de cartão e antecipação são saídas lançadas, como hoje.
- **Fiado.** Entra na receita bruta do mês da venda (DRE) e fica fora do caixa até ser recebido. *Decisão minha:* o recebimento do fiado é uma entrada lançada que mexe só no caixa, não no DRE.
- **Indicadores**, por mês e com a média do trimestre onde a planilha usa:
  - **CMV %**: CMV ÷ receita líquida. **CMO %**: pessoal (CMO) ÷ receita líquida.
  - **Prime cost**: CMV % + CMO %.
  - **Margem de contribuição %**: margem ÷ receita líquida.
  - **Ponto de equilíbrio**: despesas fixas ÷ margem de contribuição %. A média do trimestre ignora meses sem valor, como na planilha.
  - **Produtividade**: receita bruta ÷ número de funcionários. *Decisão minha:* o número é um campo do mês, que vem preenchido com os membros ativos da Equipe e a dona pode corrigir.
  - **Ticket médio de salão e de delivery**: faturamento ÷ número de pedidos ou pessoas, quando a exportação do Saipos trouxer esse número.
- **Comparativos do DRE:**
  - mês anterior;
  - mesmo mês do ano passado;
  - média do ano;
  - a soma do trimestre, do semestre e do ano, como nas colunas da planilha.
- **Metas.** São as faixas da aba "Metas":
  - CMV: 28–32%.
  - CMO: 22–27%.
  - Aluguel: 5–8%.
  - Utilidades: 3–5%.
  - Marketing: 1–5%.
  - Administrativas: 1–5%.
  - Manutenção: 1–3%.
  - Impostos: até 9%.
  - Taxa de cartão: até 3,5%.
  - Lucro líquido: 10–15% (comparado com o resultado operacional %).
  Cada indicador fica verde, amarelo ou vermelho. Cada restaurante pode editar suas faixas.
- **Previsto do fluxo de caixa.** *Decisão minha:*
  - Saldo de hoje, menos as contas a pagar em cada vencimento, mais a venda prevista de cada dia, para os próximos 35 dias.
  - A venda prevista é a média do mesmo dia da semana nas últimas 4 semanas, sem o fiado.
  - Não há prazo de recebimento de cartão: as vendas já entram no caixa no dia (regra acima).
  - Há alerta no dia em que o saldo previsto fica negativo.
  - O saldo inicial é informado uma vez, ou vem do último saldo do histórico.
- **Recorrências.** *Decisão minha:* no dia 1 de cada mês, cada despesa fixa gera um lançamento confirmado "a pagar", com o vencimento do cadastro. O valor pode ser editado no mês sem mudar a recorrência.
- **Fechar o mês.** *Decisão minha:*
  - A dona ou o suporte fecham um mês. Mês fechado não aceita lançamento, edição nem exclusão com data de competência nele.
  - Reabrir pede um motivo e fica registrado.
  - Toda alteração ou exclusão de lançamento, em qualquer mês, grava quem, quando e o antes e depois.
- **Lançamentos "a conferir" e "descartados"** não entram em nenhum painel.

### Conta dos sócios (decidido pelo dono; detalhes são decisão minha)

- Cada sócio é cadastrado em Configurar e ganha a sua folha de pró-labore.
- O lançamento leva o sócio sempre que a folha for: aporte, empréstimo do sócio, devolução de empréstimo, consumo dos sócios, pró-labore ou distribuição de lucro. Sem sócio, não grava.
- **Saldo do sócio** = aportes + empréstimos dele − devoluções − consumo. É o que a planilha faz no bloco "APORTE × NOTINHAS". O pró-labore e a distribuição aparecem na tela, mas não entram no saldo, como na planilha.
- **Consumo do sócio.** A "notinha" é registrada com valor, data e sócio. No DRE entra em "consumo dos sócios" (dedução) e não mexe no caixa, porque não entrou dinheiro.
- **Quem vê:** só a dona e o suporte. A gerente nunca vê, mesmo com o financeiro liberado.

### Engenharia de cardápio (decidido pelo dono; detalhes são decisão minha)

- **Cada prato tem:** nome, categoria, preço de venda e custo, sendo que o custo é um valor só, como na coluna "Ficha Técnica" dela. Preço e custo guardam histórico com data de início, e o cálculo de um período usa o valor que valia nele.
- **Quantidades vendidas** vêm da exportação de produtos vendidos do Saipos, por período. O histórico de 01/07/2025 a 01/07/2026 vem da planilha.
- **Por prato:**
  - CMV % = custo ÷ preço;
  - margem = preço − custo;
  - participação nas vendas = quantidade ÷ total da categoria.
- **Matriz**, dentro de cada categoria:
  - O prato é **popular** se a participação for ≥ 70% da participação média (1 ÷ número de pratos da categoria).
  - O prato é **rentável** se a margem for ≥ a margem média ponderada pelas quantidades da categoria.
  - Popular e rentável = estrela. Popular e não rentável = burro de carga. Rentável e não popular = quebra-cabeça. Nem um nem outro = cão.
- **O "custo unitário fixo" da planilha fica de fora.** Ele rateia as despesas fixas por prato, e essas despesas já estão no DRE. A tela mostra a margem bruta (preço − custo).
- **Prato sem custo** aparece na lista marcado "sem custo" e fica fora da matriz.

## Telas (aba Financeiro)

Tudo funciona a partir de 360 px. O lançamento é pensado para o celular, e os painéis rolam na horizontal só dentro das tabelas.

1. **Lançar.**
   - Campos: entrada ou saída, valor, descrição ou fornecedor, conta (sugerida e com busca), data, forma, pago ou a pagar com vencimento, e foto do comprovante opcional.
   - Um botão "repetir mensalmente" cria as despesas fixas, substituindo a aba "Custo fixo".
2. **Livro caixa.**
   - Lista com filtros por mês, conta e situação; saldo corrido; edição; marcar como pago.
3. **Vendas.**
   - Importar a planilha do Saipos, ver as vendas por dia e digitar o dia à mão.
4. **Painel.**
   - Mapa de faturamento do mês: dia da semana × semana, com totais, igual ao dela.
   - Faturamento por dia.
   - Indicadores com metas.
5. **DRE.**
   - Mês a mês, com valor e % de cada linha, os comparativos e a abertura de cada linha até os lançamentos que a compõem.
   - Exporta em PDF ou imprime, para a dona e para mandar ao contador. *Decisão minha:* o PDF segue o desenho do DRE dela (linhas, valor e %), com o nome do restaurante e o mês.
   - Botão "Fechar mês" (dona e suporte).
6. **Fluxo de caixa.**
   - Resumo do mês por conta, como na aba "Fluxo de caixa resumo", e a linha do previsto para 35 dias.
7. **Sócios**, só para dona e suporte.
   - Saldo de cada sócio no mês e acumulado, com os movimentos que o compõem.
   - Botão rápido "notinha" (sócio, valor, data).
8. **Cardápio.**
   - Matriz por categoria e tabela de pratos (preço, custo, CMV %, margem, quantidade, classificação).
   - Editar preço e custo; importar a exportação de produtos do Saipos por período.
   - A gerente liberada vê e não edita.
9. **Configurar**, só para dona e suporte:
   - sócios;
   - plano de contas, incluindo uma folha de pró-labore por sócio;
   - metas;
   - despesas fixas recorrentes;
   - saldo inicial;
   - liberar o financeiro para a gerente.

## Importações

### Vendas do Saipos

- A dona exporta o relatório de vendas no Saipos e envia o arquivo (xlsx ou csv) na tela Vendas.
- O Hub agrega por dia, por forma de pagamento e por origem.
- Reimportar um período **substitui** as vendas daquele período, sem duplicar.
- **O formato exato do arquivo ainda não é conhecido.** É preciso uma exportação de exemplo do Saipos de cada restaurante antes de construir o leitor. Até lá vale a digitação do dia.
- Mais tarde, a API do Saipos substitui o envio do arquivo, que a Aprile vai pedir ao Saipos, sem mudar os painéis.

### Histórico (serviço da Aprile)

É uma ferramenta de linha de comando rodada pela Aprile, não uma tela da dona. Ela lê a planilha (xlsx, ou exportada do Google Sheets) de um restaurante em três passos.

1. **Ler.**
   - As abas de livro caixa ("Fluxo de caixa", e o bloco equivalente no arquivo do Seu Beira Mar) viram lançamentos.
   - *Decisão minha:* as linhas VENDAS do livro caixa são o valor das vendas do dia. O "Mapa de faturamento" serve para quebrar esse valor por forma de pagamento quando o total do dia bate, e para conferir. Dia em que os dois não batem, ou que só existe no mapa, vai para o relatório de pendências.
   - As abas "Custo fixo" e "Metas" viram as recorrências e as metas.
2. **Propor a ligação.**
   - Gera um arquivo com cada classificação distinta encontrada, a quantidade de linhas, a conta sugerida e as letras de forma de pagamento.
   - A Aprile revisa e corrige o arquivo.
3. **Importar e conferir.**
   - Grava tudo com origem "importação" e mostra, mês a mês, o resultado do DRE calculado pelo Hub ao lado do DRE da planilha, com as diferenças.
   - Linhas de valor ilegível ou fórmula quebrada vão para um relatório de pendências, nunca para o banco.
   - Rodar de novo para o mesmo restaurante substitui só o que veio da importação anterior.

**O que a planilha do Seu Beira Mar tem de diferente** (13 abas, conferidas fórmula a fórmula em 09/12/2026):
- **Dois tipos de mês.**
  - De 24/06/2026 em diante há livro caixa (aba "Fluxo") e o importador grava lançamento por lançamento.
  - De janeiro a maio de 2026 só existem os totais do mês, digitados no "DRE mensal" e no "Regime Caixa", e as vendas por dia no "Mapa Faturameto". *Decisão minha:* esses meses entram como **mês resumido**. Há um lançamento por folha com o total do DRE dela, datado no último dia do mês e com a descrição "Total do mês (planilha)". As vendas entram por dia, vindas do mapa, com forma "não informado". O DRE do Hub para esses meses fica igual ao dela por construção.
- **As linhas VENDAS do livro caixa são fórmulas que puxam o mapa.** Os dois sempre batem, e a regra de precedência acima vale sem conflito.
- **O DRE de junho em diante foi somado à mão** a partir do livro caixa (células como `=620.49+351.18`). É aqui que o relatório de diferenças importa: cada diferença sai com os lançamentos envolvidos.
- **Indicadores quebrados.** Os indicadores do DRE dela apontam para linhas erradas, e a produtividade usa 13 funcionários fixo. O Hub usa as fórmulas certas (as do Bossa). O ticket médio digitado por ela entra como dado do mês.
- **Datas com ano errado** (uma linha em 2023 e outra em 2027 no meio de 2026). Toda data fora do bloco do mês em que está vai para pendências.
- **Sócios.** São cinco pessoas com aportes, "notinhas" de consumo (abas "Consumo Grasi" e "Consumo Elaine", e a aba "Consumo viko", que é citada mas não existe mais) e empréstimos lançados como entrada com a classificação "Pró-labore".
  - O arquivo de ligação diz de que sócio é cada aba de consumo. Hoje a aba "Consumo Grasi" é somada como Loredano.
  - Uma entrada com classificação de pró-labore vira "empréstimo do sócio".
  - Uma referência à aba que não existe vai para pendências.
- **Fica de fora:** "Orçamento" e "Forecast" (quase vazios, com `#REF!`) e "Análise Comparativa" (um único mês, abril de 2024, num modelo antigo).
- **Metas.** A aba "Metas" dela só tem os nomes das categorias, sem faixas. *Decisão minha:* as faixas do Bossa servem de padrão para os dois, e cada dona edita as suas.
- **Cardápio.** São 128 pratos, 114 deles com custo, quantidade e valor vendidos de 01/07/2025 a 01/07/2026.
  - Viram pratos com preço e custo, mais um período de vendas com essas quantidades.
  - As letras das colunas A (N/F) e B (A, B, D, E, K, M, R, S) parecem categoria. O arquivo de ligação diz o que cada uma é, e a Aprile confirma com a dona.
  - Algumas fórmulas de margem das últimas linhas estão invertidas. O Hub recalcula tudo e não importa margens.

## Dados (Supabase, mesmo projeto do Hub)

- **`fin_accounts`**: restaurante, nível (grupo, conta, folha), pai, nome, grupo do DRE e sinal, ordem, ativa.
- **`fin_entries`**: os lançamentos.
  - Restaurante, tipo (entrada ou saída), valor em centavos, descrição, fornecedor e folha.
  - Datas de competência, vencimento e pagamento; forma.
  - Situação: `a_conferir`, `confirmado` ou `descartado`.
  - Origem: `manual`, `importacao`, `bot`, `sefaz` ou `recorrencia`.
  - Comprovante: caminho num bucket privado do Storage.
  - Quem criou, quem conferiu e quando.
- **`fin_sales_daily`**: restaurante, dia, forma, origem, valor e número de pedidos ou pessoas (opcional), mais a importação de onde veio.
- **`fin_aliases`**: restaurante, texto normalizado e folha. Alimentado pela importação e pelas correções.
- **`fin_recurring`**: as despesas fixas que geram lançamentos a pagar todo mês.
- **`fin_settings`**: restaurante, metas (faixas), saldo inicial e financeiro liberado à gerente (sim ou não).
- **`fin_months`**: restaurante, mês, número de funcionários, fechado (quem e quando), e o histórico de reaberturas com motivo.
- **`fin_audit`**: cada alteração ou exclusão de lançamento, com quem, quando, antes e depois.
- **`fin_partners`**: restaurante, nome, ativo. `fin_entries` ganha o sócio (opcional, obrigatório nas folhas de sócio).
- **`menu_items`**: restaurante, nome, categoria, código do Saipos (opcional), ativo. **`menu_item_prices`**: prato, desde, preço e custo.
- **`menu_sales`**: restaurante, prato, início e fim do período, quantidade, valor e a importação de onde veio. Reimportar o mesmo período substitui.
- **`fin_imports`**: registro de cada importação (vendas ou histórico): arquivo, período, linhas lidas, gravadas e com pendência.

Os cálculos dos painéis ficam em funções SQL (`security definer`, com checagem de função como no resto do Hub) ou em views com RLS. Assim o app só desenha e a regra fica num lugar só.

## Abordagens consideradas

1. **Hub substitui as planilhas, com importação do histórico (escolhida).** As fórmulas deixam de quebrar, o bot e a SEFAZ entram no mesmo banco e a Aprile vende a implantação. A troca é que a dona muda de hábito, e por isso o lançamento precisa ser mais rápido que a planilha.
2. **Hub lê as planilhas do Google Drive e só desenha os painéis.** Ela não mudaria de hábito, mas as fórmulas e erros continuariam. O bot e a SEFAZ não teriam onde gravar. Descartada.
3. **Ferramenta de BI pronta (Looker Studio, Power BI) sobre as planilhas.** Rápida de montar, mas não é produto da Aprile e herda os mesmos erros. Descartada.

## Decidido pelo dono

- Painel completo, com DRE e fluxo de caixa. As vendas do Saipos entram pela planilha exportada (caminho A) enquanto a API não chega.
- O histórico vem junto, como serviço da Aprile.
- O projeto 2 é um bot da Aprile (número próprio) que lê as fotos do grupo de financeiro e põe os lançamentos numa fila "a conferir". A fila é aprovada pela Aprile e pela dona.
- O bot de atendimento e as reservas ficaram para o fim da fila.
- Letras de forma de pagamento: P = Pix, D = dinheiro, B = boleto, C = cartão PJ.
- A gerente, mesmo liberada, não vê pró-labore.
- Desenho aprovado em 09/12/2026, antes da conferência das abas do Seu Beira Mar.

- Conta dos sócios e engenharia de cardápio entram neste projeto.

## Depende do dono antes de construir os leitores

- Exportação de **vendas** do Saipos de cada restaurante (para o leitor de vendas diárias).
- Exportação de **produtos vendidos** do Saipos (para o leitor do cardápio).
Sem elas, o resto do projeto anda, e as telas aceitam digitação.

## Deixado para quem constrói

- A biblioteca de gráficos, em linha com o visual do Hub (tokens, Lora e Manrope).
- O formato interno da exportação PDF do DRE.
- O modo de ler o xlsx no navegador (vendas) e na linha de comando (histórico).
