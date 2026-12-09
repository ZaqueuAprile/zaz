# Notas fiscais de compra (SEFAZ) — desenho

Projeto 3 do financeiro do Hub Aprile. Sai do desenho do financeiro (`2026-12-09-hub-financeiro-design.md`, linha 29: "Notas fiscais de compra da SEFAZ, por certificado A1, ou pelo envio do XML enquanto o certificado não chega") e usa o que os projetos 1 e 2 deixaram: `origin = 'sefaz'`, `status = 'a_conferir'`, a aba Conferir e a sugestão de conta do bot.

O dono pediu para seguir sem perguntas ("pode seguir enquanto eu providencio o que me pediu"). Tudo marcado **[decisão Aprile/Claude]** foi decisão minha, para ele conferir.

## Por quê

Toda compra com nota (peixaria, distribuidora de bebidas, gás, embalagem) já existe na SEFAZ. Hoje alguém digita isso de novo na planilha, ou esquece, e o CMV fica errado. Puxando a nota, a compra entra sozinha como "a conferir", com fornecedor, valor, vencimentos das parcelas e os itens; a dona só confere a conta e aprova.

## Metas

- **Já, sem certificado:** a dona ou a Aprile sobe um ou vários arquivos XML de NF-e no Hub e cada nota vira lançamento(s) `a_conferir`.
- **Com o certificado A1 do restaurante:** o Hub busca sozinho, no máximo uma vez por hora, as notas emitidas contra o CNPJ do restaurante (Distribuição de DF-e do Ambiente Nacional) e faz o mesmo.
- Cada nota vira um lançamento por parcela (duplicata), com vencimento; à vista vira um lançamento já pago.
- A mesma nota nunca vira lançamento duas vezes, venha do XML, da SEFAZ ou das duas.
- Nota cancelada pelo fornecedor some da fila; se já foi aprovada, o Hub avisa.
- Os itens da nota ficam guardados para consulta (e para o custo do cardápio no futuro).

## Fora do escopo

- Emitir nota, escriturar, apurar imposto, qualquer obrigação fiscal (o contador continua com isso).
- NFC-e, CT-e, NFS-e (nota de serviço municipal). Só NF-e modelo 55.
- Manifestar "Confirmação da operação", "Desconhecimento" ou "Operação não realizada". O Hub só dá **Ciência da operação**, que é o necessário para baixar o XML completo e não tem efeito fiscal.
- Ligar item da nota a item do cardápio (ficha técnica). Fica para os extras.
- Conciliar com extrato bancário.

## Não pode acontecer

- Lançamento de nota contar no DRE ou no fluxo antes de aprovado.
- A mesma chave de acesso gerar lançamentos duas vezes no mesmo restaurante.
- Nota de outro CNPJ entrar no financeiro do restaurante.
- O certificado A1 (que assina em nome da empresa) ou a senha dele chegar ao navegador, a log, ao repositório, ou ficar guardado em claro.
- O Hub ser bloqueado pela SEFAZ por consultar demais (erro 656 / consumo indevido).
- Uma nota cancelada continuar "a conferir".

## Abordagens consideradas

1. **XML no Hub agora + certificado A1 consultando a SEFAZ direto (Distribuição DF-e), numa Edge Function agendada.** **Escolhida [decisão Aprile/Claude]**: é o que o desenho do financeiro pede, não tem custo por nota e não depende de terceiro. O risco é técnico (SOAP com certificado de cliente e assinatura XML no runtime das Edge Functions), então a parte do XML, que não tem esse risco, vem primeiro e já resolve sozinha.
2. **Serviço pago de captura de notas** (Qive/Arquivei, NFe.io, Focus etc.). Descartada por ora: custo mensal por CNPJ e mais um fornecedor com o certificado da empresa. Fica como plano B se o runtime não aguentar o certificado de cliente.
3. **Só XML**, sem automação. Descartada como solução final (a dona teria de pedir XML a cada fornecedor), mas é exatamente a primeira metade da escolhida.

## Como funciona

### Cadastro do restaurante

- CNPJ do restaurante: `restaurants.cnpj` (já existe). Sem CNPJ, a aba Notas pede para cadastrar e não importa nada. A Aprile cadastra em Configurar (só suporte edita o CNPJ) **[decisão Aprile/Claude]**.
- A nota só é aceita se o destinatário (`dest/CNPJ`) for o CNPJ do restaurante. CPF ou outro CNPJ: recusada, com o motivo na tela.

### A nota

Tabela `fin_nfe`, uma linha por restaurante e chave de acesso (`unique (restaurant_id, chave)`):
`chave` (44 dígitos), `numero`, `serie`, `emitida_em` (data), `emitente_cnpj`, `emitente_nome` (nome fantasia, senão razão social), `valor_cents` (`vNF`), `situacao` (`resumo` — só o resumo da SEFAZ, aguardando o XML; `lancada`; `cancelada`; `recusada`), `motivo` (texto da recusa), `origem` (`xml` ou `sefaz`), `xml_path` (arquivo no bucket `fin-comprovantes`, em `<restaurant_id>/nfe/<chave>.xml`), `created_at`, `cancelada_em`.

Itens em `fin_nfe_itens`: `nfe_id`, `n` (número do item), `codigo`, `descricao`, `ncm`, `cfop`, `unidade`, `quantidade` (numeric), `valor_unit_cents`, `valor_cents`.

Ligação com os lançamentos em `fin_nfe_lancamentos`: `nfe_id`, `entry_id`, `parcela` (1..n), `duplicate_of` (lançamento parecido que já existia).

### Da nota para lançamentos

Para uma NF-e completa (`nfeProc` ou `NFe`) aceita:

- **Com duplicatas** (`cobr/dup`): um lançamento `saida` por duplicata, valor `vDup`, `due_on = dVenc`, `paid_on` nulo, forma `boleto`, descrição `NF <nNF> — <fornecedor> (<i>/<n>)` (sem o "(i/n)" quando há uma só).
- **Sem duplicatas:** um lançamento com `vNF`. A forma vem de `pag/detPag/tPag`: `01` dinheiro, `03` cartão de crédito → `cartao_pj`, `04` débito, `17` pix, `16`/`18` transferência; nesses casos `paid_on = emitida_em`. `15` boleto, `90` sem pagamento, `99` outros ou ausente → a pagar, vencimento = emissão. **[decisão Aprile/Claude]**
- Todos: `competence_on = emitida_em`, `supplier` = fornecedor, `status = 'a_conferir'`, `origin = 'sefaz'`, `receipt_path = xml_path`, `account_id` sugerido pela mesma regra do bot (`sugerirContaBot`, pelo fornecedor; nunca folha de sócio), senão nulo.
- **Possível duplicado:** como no bot — mesmo restaurante, tipo e valor, não descartado, data a até 3 dias. Lança mesmo assim e grava `duplicate_of`; a fila mostra o aviso. Uma foto do mesmo boleto mandada no grupo vai aparecer assim. **[decisão Aprile/Claude]**
- Soma das duplicatas diferente de `vNF` (desconto, frete à parte): segue as duplicatas, que é o que será pago.
- **Mês fechado:** se a competência cai em mês fechado, a nota fica `lancada` sem lançamento daquela parcela e o motivo "Mês fechado." aparece na lista de notas, para lançar à mão se for o caso.

### Cancelamento

Evento de cancelamento (`procEventoNFe` com `tpEvento = 110111`, ou resumo de evento da SEFAZ) para uma chave conhecida:

- Lançamentos ainda `a_conferir` dessa nota → `descartado`.
- Já `confirmado` → nada muda no lançamento; a nota fica `cancelada` e aparece com alerta "Nota cancelada depois de aprovada" na aba Notas e no topo da Conferir, até alguém dispensar.
- Chave ainda desconhecida: guarda a nota como `cancelada` (sem lançamentos), para que um XML que chegue depois não seja lançado.

### Envio do XML (já, sem certificado)

- Aba **Financeiro → Notas** (dona e suporte; a gerente não vê, como a Conferir) **[decisão Aprile/Claude]**: botão "Enviar XML" aceita vários `.xml` de uma vez (até 50 arquivos, 1 MB cada).
- O app manda cada arquivo para a Edge Function `fin-nfe-xml` com o token do usuário; a função confere que ele é `fin_can_admin` do restaurante, lê o XML no servidor e grava com service role. Resultado por arquivo: "Lançada (2 parcelas)", "Já estava no Hub", "Recusada: nota de outro CNPJ", "Não é uma NF-e", "Cancelamento registrado".
- XML de evento de cancelamento também é aceito.
- O Hub não confere a assinatura digital da nota **[decisão Aprile/Claude]**: quem sobe é a dona ou a Aprile, e a aprovação é humana. A automação pela SEFAZ traz a nota da fonte.

### Certificado A1

- Configurar → **Notas da SEFAZ** (dona e suporte): enviar o arquivo `.pfx`/`.p12` e a senha. A Edge Function `fin-nfe-certificado` abre o arquivo, confere que o CNPJ do certificado tem a mesma raiz (8 primeiros dígitos) do CNPJ do restaurante, e que não está vencido. Mostra de volta: titular, CNPJ, validade. Botão "Remover certificado".
- Guardado **cifrado** (AES-256-GCM, chave na variável `FIN_NFE_KEY` da função, nunca no banco) numa tabela só do service role, `fin_nfe_certificados` (`restaurant_id`, `pfx_cifrado`, `senha_cifrada`, `cnpj`, `titular`, `valido_ate`, `created_at`). O app só lê, por uma função, `cnpj`, `titular`, `valido_ate` e o estado da busca. **[decisão Aprile/Claude]**
- 30 dias antes de vencer, a seção mostra "Certificado vence em dd/mm/aaaa"; vencido, a busca para e avisa.

### Busca automática na SEFAZ

Edge Function `fin-nfe-sync`, chamada a cada 15 minutos pelo `pg_cron` com o cabeçalho `x-cron-secret` (mesmo padrão do `reservation-reminders`); a SEFAZ é consultada no máximo 1 vez por hora por restaurante, porque só entra quem tem `proxima_em` já vencida. Para cada restaurante com certificado válido e cujo `proxima_em` já passou:

1. Consulta `nfeDistDFeInteresse` (Ambiente Nacional, produção, `cUFAutor` = código IBGE da UF do restaurante, `fin_settings.uf`, padrão `BA`/29, editável em Configurar junto do CNPJ **[decisão Aprile/Claude]**) com `distNSU/ultNSU` = último NSU guardado. Até 5 lotes por rodada enquanto `ultNSU < maxNSU`.
2. Cada documento (`docZip`, base64 + gzip):
   - `resNFe` (resumo): guarda a nota como `resumo`. No fim da rodada, os resumos ainda sem Ciência (`fin_nfe.ciencia_em` nula, os novos e os que falharam antes) recebem o evento **Ciência da operação** (`210210`), assinado com o certificado, num lote de até 20; registrada ou recusada de vez, grava `ciencia_em`, senão vai de novo na próxima busca. O XML completo vem numa rodada seguinte.
   - `procNFe`: segue "Da nota para lançamentos".
   - `resEvento`/`procEventoNFe` de cancelamento: segue "Cancelamento".
   - Outros: ignora.
3. Guarda o NSU em `fin_nfe_sync` (`restaurant_id`, `ult_nsu`, `max_nsu`, `ultima_em`, `proxima_em`, `ultimo_status`, `ultimo_erro`).
4. Regras para não ser bloqueado: `cStat 137` (nada novo) → `proxima_em = agora + 1 h`; `656` (consumo indevido) → `agora + 1 h` e registra; erro de rede/SEFAZ fora → tenta na próxima hora; nunca mais de uma consulta por restaurante a cada hora quando não houve documento novo.

Configurar mostra: "Última busca: dd/mm hh:mm — N notas novas" ou o erro em português ("SEFAZ fora do ar", "Certificado recusado", "Consultas demais, tentando de novo em 1 hora").

**Risco técnico, marcado para o construtor:** a consulta exige TLS com certificado de cliente e o evento exige assinatura XML (XMLDSig, RSA-SHA1, C14N). O transporte e a assinatura ficam isolados atrás de portas, com testes por vetores gerados localmente; se o runtime das Edge Functions não aceitar certificado de cliente (`Deno.createHttpClient`), o plano B é rodar a mesma lógica num script Node (`scripts/fin/`) agendado — decidido depois do primeiro teste real.

### No Hub

- **Notas** (nova aba, admin): "Enviar XML"; lista do mês (data, fornecedor, número, valor, situação, parcelas) com filtro de mês; detalhe da nota com os itens e os lançamentos ligados; alertas de nota cancelada depois de aprovada (com "Dispensar").
- **Conferir:** lançamentos de nota aparecem com "Nota <n> de <fornecedor>" e um link "Ver nota" (abre o detalhe), no lugar da foto.
- **Livro Caixa:** sem mudança; o lançamento de nota é igual aos outros.

## Segurança

- Leitura do XML e do certificado só no servidor; o app nunca recebe o `.pfx`, a senha ou o XML do certificado.
- `fin_nfe`, `fin_nfe_itens`, `fin_nfe_lancamentos`, `fin_nfe_sync`: leitura só para `fin_can_admin`; escrita só pelo service role.
- `fin_nfe_certificados`: nenhum acesso do app; o app vê só os campos públicos por função `security definer`.
- Lançamento `origin = 'sefaz'` não confirmado fica invisível para a gerente, como o do bot (mesma regra de RLS estendida) e o XML em `<rid>/nfe/` segue a mesma regra dos arquivos em `bot/`. **[decisão Aprile/Claude]**
- Log: só ids, chave de acesso, NSU, códigos de status. Nada de conteúdo da nota.

## Testes

- Parser: NF-e com duplicatas, à vista em pix, sem `pag`, com `nfeProc` e sem, evento de cancelamento, XML que não é NF-e, destinatário CPF. Fixtures sintéticos (CNPJs de teste), nunca notas reais de cliente.
- Mapeamento para lançamentos: parcelas, à vista, formas, descrição, sugestão de conta, duplicado, mês fechado.
- Importação: mesma chave duas vezes; XML depois do resumo; cancelamento antes e depois de aprovar; cancelamento de chave desconhecida seguido do XML.
- Certificado: cifra e decifra; pfx de teste gerado no teste com `node-forge`; CNPJ de outra raiz recusado; vencido recusado.
- DF-e: envelope SOAP de consulta; leitura do retorno com `docZip` (gzip de verdade); regras de `cStat` 137/138/656; assinatura do evento verificável com a chave pública do certificado de teste.
- Banco: RLS (gerente não vê notas nem lançamentos `sefaz` a conferir; dona vê), certificados sem acesso do app, unicidade da chave.
- Telas: enviar XML e ver o resultado por arquivo; lista e detalhe; Conferir com "Ver nota"; Configurar com certificado e estado da busca.

## O que fica para quem constrói

- Bibliotecas: `fast-xml-parser` para ler XML e `node-forge` para o `.pfx` e a assinatura (as duas rodam em Deno via `npm:` e em Node nos testes).
- Endereços exatos dos serviços (Distribuição DF-e e Recepção de Evento do Ambiente Nacional, produção) e o layout `distDFeInt` 1.01 / evento 1.00, conferidos na documentação oficial.
- Divisão em módulos, seguindo `supabase/functions/_shared/finbot/`.

## Depende do dono

- CNPJ de cada restaurante cadastrado.
- Os XMLs das notas (o contador ou os fornecedores costumam ter) para usar já.
- O certificado A1 de cada restaurante e a senha, quando chegar.
- Agendar o `fin-nfe-sync` no `pg_cron` quando o certificado estiver no Hub.
