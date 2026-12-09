# Ficha técnica por ingrediente — desenho

Projeto 5 do financeiro do Hub Aprile, primeiro dos extras. Sai do desenho do financeiro (`2026-12-09-hub-financeiro-design.md`, "Ficha técnica por ingrediente (receita, rendimento, preço de cada insumo)") e do desenho das notas da SEFAZ ("Ligar item da nota a item do cardápio (ficha técnica). Fica para os extras."). Usa o que já existe: `menu_items` / `menu_item_prices` (preço e custo com histórico), a aba Cardápio (engenharia de cardápio) e os itens das notas em `fin_nfe_itens`.

O dono pediu para seguir sem perguntas, como nos projetos 2 e 3. Tudo marcado **[decisão Aprile/Claude]** foi decisão minha, para ele conferir.

## Por quê

Hoje o custo de cada prato é um número só, digitado à mão a partir de uma ficha em planilha, e envelhece: o peixe sobe, o custo do prato no Hub continua o do ano passado, a margem e a matriz do cardápio mentem. Com a ficha técnica, o custo do prato sai da soma dos ingredientes; com a nota da SEFAZ ligada ao ingrediente, o preço do ingrediente acompanha a última compra. A dona vê quando um prato ficou mais caro de fazer e decide se reajusta o preço.

## Metas

- Cadastrar **insumos** (ingredientes comprados): nome, unidade de compra (kg, L ou unidade) e preço por essa unidade, com histórico e de onde veio o preço (digitado ou nota).
- Cadastrar **preparos** (base feita na cozinha, como molho, massa, caldo): uma receita de insumos e/ou outros preparos com um rendimento; o custo por unidade do preparo é calculado.
- Montar a **ficha técnica** de cada prato do cardápio: lista de insumos e preparos com quantidade e, por linha, o fator de correção (perda na limpeza/cocção).
- Ver o **custo pela ficha** de cada prato, com preços de hoje, e quanto ele difere do custo registrado no Cardápio.
- **Ligar itens das notas a insumos.** Uma vez ligado (fornecedor + código do produto), toda nota nova daquele produto atualiza o preço do insumo sozinha, já convertida para a unidade do insumo.
- Atualizar o custo do prato no Cardápio com um toque, a partir da ficha.

## Fora do escopo

- Estoque, inventário, baixa de estoque pela venda, ordem de compra.
- CMV teórico × CMV real (fica para depois; o DRE continua com CMV por compras, como no desenho do financeiro).
- Modo de preparo, fotos, tabela nutricional, alergênicos.
- Ficha de bebidas de bar com dose (cabe como insumo em mL, mas sem tela própria de drinks).
- Ligar item de nota a insumo por inteligência artificial. **[decisão Aprile/Claude]** v1 sugere por texto parecido e quem liga é a pessoa.

## Não pode acontecer

- O custo de um período passado mudar sozinho. O histórico de `menu_item_prices` só muda quando alguém aperta "Atualizar custo" (que grava uma linha nova com data de hoje).
- Um preparo usar a si mesmo, direto ou por outros preparos (ciclo).
- Preço de insumo errado por unidade trocada (ex.: nota em caixa de 12, insumo em unidade, gravado como preço da caixa). A ligação guarda o fator de conversão e mostra a conta antes de salvar.
- Gerente ver custo, preço de insumo ou ficha. **[decisão Aprile/Claude]** Tudo da ficha é só para `fin_can_admin` (dona e suporte), como o Cardápio já trata custo.
- Dinheiro em ponto flutuante. Preço de insumo em centavos por unidade de compra (inteiro); quantidade em `numeric`; o custo calculado arredonda para centavos só no fim de cada prato.

## Abordagens consideradas

1. **Insumos + preparos + fichas no próprio Hub, com preço vindo das notas por ligação fornecedor+código.** **Escolhida [decisão Aprile/Claude]**: usa os itens que o projeto 3 já guarda, não depende de terceiro, e o custo deixa de envelhecer sem trabalho manual depois da primeira ligação.
2. **Ficha só com insumos (sem preparos).** Mais simples, mas restaurante com molho/massa da casa teria de repetir a receita do molho em cada prato e corrigir em dez lugares quando ela muda. Descartada.
3. **Ficha substitui o custo do Cardápio automaticamente.** Descartada: mudaria a margem e a matriz de meses passados sem ninguém pedir, e a dona perde o controle de quando o custo "oficial" muda. Fica o botão "Atualizar custo".

## Como funciona

### Unidades

- Insumo tem `unidade` ∈ `kg`, `L`, `un` (unidade de compra/preço).
- Na ficha e no preparo, a quantidade é digitada em `g`, `mL` ou `un`, conforme a unidade do insumo (kg↔g, L↔mL, un↔un). Guardada na unidade base (g, mL, un) como `numeric`.
- Preparo tem rendimento em `g`, `mL` ou `un` (ex.: "rende 2.000 g"). Usado na ficha em g/mL/un.

### Tabelas

- `fin_insumos`: `id`, `restaurant_id`, `nome` (único por restaurante, sem diferenciar maiúsculas), `unidade` (`kg`/`L`/`un`), `ativo`.
- `fin_insumo_precos`: `insumo_id`, `desde` (date), `preco_cents` (centavos por kg/L/un, inteiro ≥ 0), `origem` (`manual` ou `nota`), `nfe_item_id` (quando veio de nota), pk (`insumo_id`, `desde`, `origem`). Preço vigente = linha de maior `desde`; no mesmo dia, a `manual` ganha da `nota` **[decisão Aprile/Claude]** (quem digitou sabe o que fez).
- `fin_preparos`: `id`, `restaurant_id`, `nome`, `rendimento` (numeric > 0), `unidade_rendimento` (`g`/`mL`/`un`), `ativo`.
- `fin_receita_linhas`: `id`, `restaurant_id`, dono da receita = exatamente um de (`menu_item_id`, `preparo_id`), componente = exatamente um de (`insumo_id`, `componente_preparo_id`), `quantidade` (numeric > 0, na unidade base), `fator_correcao` (numeric ≥ 1, padrão 1; custo da linha = quantidade × fator × preço por unidade base), `ordem`.
- `fin_insumo_ligacoes`: `restaurant_id`, `emitente_cnpj`, `codigo` (código do produto na nota), `insumo_id`, `fator` (numeric > 0: quantas unidades do insumo vêm em 1 unidade da nota; ex.: nota "CX" de 12 un → 12; nota "KG" e insumo kg → 1; nota "UN" de 500 g e insumo kg → 0,5), `unidade_nota` (unidade da nota normalizada em maiúsculas, `''` quando a nota não traz unidade), pk (`restaurant_id`, `emitente_cnpj`, `codigo`, `unidade_nota`) — cada unidade da nota (ex.: CX e UN do mesmo código) tem seu próprio fator. *(Ajuste da revisão final.)* A unidade de um insumo não pode mudar depois que ele tem preço, receita ou ligação.
- Ciclo de preparos barrado por trigger em `fin_receita_linhas` (busca recursiva a partir do componente; se chega ao dono, erro `ciclo_preparo`).

### Custo

- Custo por unidade base de um insumo = preço vigente ÷ 1.000 (kg→g, L→mL) ou ÷ 1 (un).
- Custo de um preparo por unidade base = soma das linhas ÷ rendimento.
- Custo de um prato = soma das linhas (insumos e preparos), arredondado para centavos.
- Linha com insumo sem preço ou preparo com linha sem preço → o prato mostra "custo incompleto" e lista o que falta; o total mostrado é parcial e não pode ir para o Cardápio.
- Cálculo numa função SQL `fin_custo_fichas(rid)` (security definer, só admin) que devolve, por prato com ficha: custo em centavos, completo (bool), lista do que falta; e por preparo o custo por unidade. **[decisão Aprile/Claude]** No banco, para a regra ser uma só (tela e qualquer relatório futuro).

### Preço vindo da nota

- Quando uma nota é importada (XML ou SEFAZ) e um item dela tem ligação (`emitente_cnpj` + `codigo` + unidade da nota), grava em `fin_insumo_precos` (`origem = nota`, `desde` = data de emissão) o preço = (`valor_cents` ÷ `quantidade`, ou `valor_unit_cents` sem quantidade) ÷ `fator`, arredondado uma vez. Se já há preço de nota mais novo, não sobrescreve.
- Ao criar uma ligação nova, aplica-se a nota mais recente daquele produto na hora (o insumo já sai com preço).
- Feito na importação do projeto 3 (`importarDocumento`), por uma função SQL `fin_insumos_da_nota(nfe_id)` chamada pelo store depois de gravar os itens. **[decisão Aprile/Claude]** Nota cancelada não apaga preço (o preço de mercado continua válido).

### No Hub

- **Aba "Insumos"** (depois de Cardápio, só admin):
  - Lista de insumos: nome, unidade, preço vigente, de onde veio (digitado / nota de <fornecedor> em dd/mm), variação desde o preço anterior.
  - Novo/editar insumo; registrar preço manual.
  - **"Itens de notas sem insumo"**: itens das notas dos últimos 90 dias cujo fornecedor+código não tem ligação, agrupados por fornecedor+código (descrição, unidade da nota, último preço). Para cada um: ligar a um insumo existente (busca com sugestão por nome parecido) ou criar insumo novo a partir dele; campo do fator com a conta mostrada ("1 CX = 12 un → R$ 4,50 por un"). Ou "Ignorar" (embalagem, gás: não é ingrediente) — grava ligação com `insumo_id` nulo e some da lista.
  - Preparos: lista e editor de receita (igual ao da ficha) com rendimento.
- **Cardápio**: cada prato ganha "Ficha técnica" (abre o editor). Na tabela, ao lado do custo registrado, o "custo pela ficha" e a diferença em %. Se a ficha está completa e difere do registrado, botão **"Atualizar custo"** grava `menu_item_prices` com `desde` = hoje, preço atual mantido e custo novo.
- **Editor de ficha/preparo**: linhas com busca de insumo ou preparo, quantidade (na unidade base), fator de correção (opcional, padrão 1), custo da linha e total; aviso de linha sem preço.

## Segurança

- Todas as tabelas novas com RLS; leitura e escrita só `fin_can_admin(restaurant_id)`. Gerente não vê nada.
- `fin_insumos_da_nota` só pelo service role (chamada pela importação); `fin_custo_fichas` checa `fin_can_admin`.
- Restaurante isolado: toda linha carrega `restaurant_id` e as FKs compostas impedem ligar insumo de um restaurante na ficha de outro.

## Testes

- Banco (PGlite): RLS (gerente não lê, outro restaurante não lê), ciclo de preparo barrado, unicidade de nome, `fin_custo_fichas` (insumo kg em g, L em mL, un; fator de correção; preparo dentro de preparo; incompleto), `fin_insumos_da_nota` (fator, não sobrescreve nota mais nova, ignora item sem ligação e ligação ignorada).
- Importação: nota com item ligado grava preço; sem ligação não grava.
- App: aba só admin; criar insumo e preço; ligar item de nota com fator e ver a conta; ignorar item; ficha com preparo mostra total; custo incompleto bloqueia "Atualizar custo"; "Atualizar custo" grava linha nova com data de hoje.

## O que fica para quem constrói

- Como sugerir insumo por nome parecido (normalizar acento/caixa, palavras em comum basta).
- Layout das telas, seguindo as abas existentes e funcionando a partir de 360 px.
- Detalhes de UX do editor (ordenar linhas, atalhos).

## Depende do dono

- Conferir as decisões marcadas.
- A primeira carga das fichas (as fichas que a dona já tem em planilha) é trabalho de implantação da Aprile, fora deste projeto. Se ele mandar a planilha de fichas, dá para importar depois.
