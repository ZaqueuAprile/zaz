# Hub Aprile — etapas 1 e 2: base, bot e reservas

Data: 08/12/2026 · Decisões do Zaqueu na conversa de 08/12/2026.

## Para que serve

O Hub é o sistema que o dono e a equipe de cada restaurante cliente usam no dia a dia.
Hoje existe só um protótipo de demonstração (`aprile/hub/index.html`, dados de exemplo,
nada salvo). Esta etapa cria o Hub de verdade, com login e os dados reais, começando pelo
que destrava o primeiro cliente (dois restaurantes, dois CNPJs e dois contratos
independentes):

1. **Base:** login, restaurantes, equipe com permissões por função e o esqueleto visual.
2. **Bot e reservas:** a aba do bot do WhatsApp e as reservas de mesa confirmadas pelo bot
   sozinho, com controle de lotação.

O contrato promete Hub, fila, relatórios e cardápio até a semana 4 do cronograma, contada da
entrega do formulário de partida. As etapas 3 a 5 (operação, cardápio e gestão) vêm em
desenhos próprios, logo depois deste, e usam a mesma base.

## Metas

- Cada pessoa entra com o seu login e vê só os restaurantes de que faz parte. Um dono de dois
  restaurantes troca entre eles sem sair.
- A aba do bot mostra se o WhatsApp está conectado, permite reconectar por QR Code, mostra
  indicadores e as conversas, e devolve uma conversa pausada para o bot.
- O bot do WhatsApp faz, muda e cancela reservas sozinho, dentro da lotação configurada, e
  passa para a equipe os grupos grandes e os eventos.
- A equipe vê a agenda do dia, lança reservas que chegam por outros canais e marca chegada
  ou não comparecimento. Tudo atualiza na tela na hora.

## Fora destas etapas

- Fila de espera, checklists e delivery (etapa 3); editor de cardápio e página do cardápio
  (etapa 4); fichas, CMV, DRE, caixa e relatórios (etapa 5); cartão fidelidade (etapa 6).
- Mapa de mesas, escolha de mesa, junção de mesas.
- Sinal ou pagamento antecipado de reserva.
- Responder clientes pelo Hub: a equipe continua respondendo pelo WhatsApp do celular da casa.
- Pousadas: o desenho é só para restaurantes. A base fica pronta para pousadas depois, sem
  telas de pousada agora.

## O que seria fracasso, mesmo funcionando

- O bot confirmar mais pessoas do que os lugares da faixa, inclusive quando dois clientes
  pedem o mesmo horário ao mesmo tempo.
- Um restaurante ver qualquer dado do outro (reservas, conversas, equipe, configuração).
- O token da uazapi ou a chave de serviço do Supabase chegarem ao navegador.
- Um funcionário com a função "Cozinha" ver conversas ou reservas.
- O bot mandar mensagem para quem nunca falou com ele.

## Restrições

- **Situação atual:** o bot ainda não está no ar com clientes reais (faltam as contas da
  uazapi, da Anthropic e do Supabase). As mudanças no bot e no banco podem substituir o que
  existe, sem plano de convivência. Cada restaurante do primeiro cliente tem o seu próprio
  número de WhatsApp e a sua instância uazapi.
- **Token da uazapi:** sai da tabela `restaurants` (que o navegador passa a ler) e vai para
  uma tabela só do servidor.
- **Banco e servidor:** o mesmo Supabase do bot (Postgres, Auth, Realtime, Edge Functions).
  Tabelas existentes: `restaurants`, `knowledge`, `conversations`, `messages`
  (`supabase/migrations/20261120000000_bot.sql`). Lógica do bot em
  `supabase/functions/_shared/bot/`, testada com Vitest.
- **App:** React + Vite + TypeScript, como o resto do repositório, publicado no GitHub Pages
  como nova página do build multipágina (`aprile/app/`, entrada `aprile-app` em
  `vite.config.ts`). O protótipo em `aprile/hub/` continua no ar para vendas.
- **Visual:** o do protótipo (cores, tipografia Lora e Manrope, navegação lateral no
  computador e barra inferior no celular). Precisa funcionar bem no celular: a equipe usa
  principalmente ali.
- **WhatsApp:** pela uazapi (API não oficial). O bot só fala com quem iniciou conversa; o
  lembrete de reserva vai só para quem fez a reserva pelo WhatsApp, na mesma conversa.
- **IA:** Claude Haiku 5.5 (`claude-haiku-5-5`), escolhido pelo dono, pelo SDK oficial.
- **Segredos:** token de cada instância uazapi e chave de serviço só no servidor (Edge
  Functions e tabela restrita). O navegador usa só a chave pública do Supabase, com RLS.
- **Idioma da interface:** português.

## Abordagens consideradas

1. **App novo em React sobre o mesmo Supabase do bot (escolhida).** Reaproveita o banco, o
   login e o tempo real do Supabase, e não exige servidor próprio. O visual do protótipo é o
   ponto de partida.
2. **Ligar o protótipo atual direto no banco.** Começa mais rápido, mas o protótipo é um
   arquivo único de demonstração e vira um emaranhado com login, permissões e dados reais.
3. **Painel low-code (Retool, Appsmith).** Rápido para uso interno, mas sem a cara da Aprile e
   sem como vender como produto.

## Base (etapa 1)

### Login e pessoas

- **Dona e Gerente** entram por e-mail e senha (Supabase Auth), com "esqueci a senha".
- **Atendente e Cozinha** entram pelo celular sem e-mail: digitam o código do restaurante,
  escolhem o próprio nome numa lista dos funcionários ativos e digitam um PIN de 6 dígitos.
  O PIN é guardado com hash e validado por uma Edge Function que limita tentativas: 5 erros
  seguidos bloqueiam aquele funcionário por 15 minutos, e mais de 20 erros em 15 minutos no
  mesmo restaurante bloqueiam o login por PIN do restaurante por 15 minutos. Ela devolve uma
  sessão do Supabase daquela pessoa. A forma exata de emitir a sessão fica com quem constrói.
  *(Decisão minha.)*
- Quem trabalha nos dois restaurantes tem um cadastro e um PIN em cada um, porque os
  contratos são independentes. *(Decisão minha.)*
- Funções e o que cada uma vê nestas etapas:

| Função | Bot | Reservas | Configurações e equipe |
| --- | --- | --- | --- |
| Dona | tudo, inclusive reconectar | tudo | tudo |
| Gerente | tudo, inclusive reconectar | tudo | cria e altera Atendente e Cozinha; não cria Gerente, não mexe em Dona |
| Atendente | conversas e alertas, devolver ao bot | agenda, nova reserva, editar, chegou/não veio/cancelar, sem passar do limite | não |
| Cozinha | não | não | não |

- Só a Dona cria ou altera Gerentes e outras Donas. *(Decisão minha.)*
- **Suporte da Aprile:** a Aprile entra no Hub de um cliente como um membro comum daquele
  restaurante, com a função "Suporte Aprile" (mesmos poderes da Dona), criado pelo script de
  cadastro e visível na tela Equipe; a Dona pode remover. Não existe acesso que atravesse
  restaurantes. *(Decisão minha.)*
- Uma pessoa pode estar em mais de um restaurante (tabela de vínculo pessoa × restaurante ×
  função). Toda tabela de dados tem `restaurant_id`, e as regras de RLS permitem ler e
  escrever só nos restaurantes da pessoa, conforme a função.

### Telas da base

- **Entrar** (e-mail e senha, ou código do restaurante e PIN).
- **Esqueleto:** menu com os módulos (nestas etapas: Início, Reservas, Bot, Equipe) e troca
  de restaurante no topo quando a pessoa tem mais de um.
- **Início:** resumo do dia (reservas de hoje e pessoas esperadas, conversas passadas para a
  equipe, status do WhatsApp). Os outros módulos entram nas próximas etapas.
- **Equipe:** convidar Dona ou Gerente por e-mail; criar Atendente ou Cozinha com nome,
  WhatsApp e PIN; trocar função; desativar. Mostra o código do restaurante para o login por PIN.

### Cadastro dos restaurantes

Os restaurantes e o primeiro acesso da Dona são criados pela Aprile por script (como o
`scripts/bot/carregar-dados.ts`). Não há cadastro aberto ao público.

## Bot e reservas (etapa 2)

### Horário de funcionamento estruturado

Hoje o bot recebe o horário como texto livre. Passa a existir o horário por dia da semana
(faixas de abertura, com dias fechados), editado no Hub em Configurações. Ele alimenta o bot
(para dizer se está aberto), o indicador "fora do horário" e as faixas de reserva. O texto
livre continua para observações (feriados, exceções).

### Aba do bot

```
Bot do WhatsApp          ● Conectado   [Reconectar]
─────────────────────────────────────────────────
Respostas hoje 48 · Tempo médio 6 s · Fora do horário 19
Passadas p/ equipe 3  →  [ver]
Conversas: Ana (bot) · Carlos (equipe, pausado) [devolver] …
```

- **Status da conexão:** consulta a instância na uazapi (pelo servidor) e mostra
  conectado, desconectado ou conectando.
- **Reconectar:** pede o QR Code à uazapi e mostra na tela para escanear com o celular da
  casa; atualiza sozinho quando conecta. Só Dona e Gerente.
- **Indicadores** (hoje e últimos 7 dias): respostas do bot; tempo médio entre a mensagem do
  cliente e a resposta do bot; atendimentos fora do horário de funcionamento; conversas
  passadas para a equipe; reservas feitas pelo bot.
- **Conversas:** as do dia, mais recentes primeiro, com nome ou telefone, última mensagem e
  situação (bot atendendo, com a equipe até tal hora). Abrir mostra o histórico, só leitura.
  Botão "devolver para o bot" encerra a pausa.
- **Alertas de passagem:** as passagens para a equipe ainda não vistas, com o motivo e a
  última mensagem, e um botão "visto".
- O bot passa a registrar cada passagem para a equipe com o motivo (hoje só pausa a
  conversa), para os indicadores e os alertas.
- O bot passa a marcar como lidas as mensagens que vai responder (rota de leitura da uazapi).

### Reservas: regras de lotação

Configuradas por restaurante no Hub (Dona e Gerente):

| Regra | Padrão |
| --- | --- |
| Dias e horários que aceitam reserva | do horário de funcionamento, editável |
| Faixa | a cada 30 minutos |
| Lugares reservados por faixa | definido pela casa, um número por dia da semana |
| Tempo médio de mesa | 1h30 |
| Grupo máximo que o bot confirma | 8 pessoas |
| Tolerância de atraso | 15 minutos |
| Antecedência mínima e máxima pelo bot | 2 horas e 30 dias |
| Lembrete | 3 horas antes |

- O último horário aceito é o fim da janela de reservas configurada (por exemplo 21h30),
  mesmo que a mesa dure até depois; as faixas depois da janela contam com o mesmo número de
  lugares daquele dia. *(Decisão minha.)*
- Uma reserva às `T` para `n` pessoas ocupa `n` lugares em cada faixa de `T` até
  `T + tempo médio de mesa` (sem incluir o fim).
- Cabe se, em todas essas faixas, a soma das reservas ativas (confirmada ou chegou) mais `n`
  não passar dos lugares da faixa; `T` for o início de uma faixa aceita naquele dia; não houver
  bloqueio; e a antecedência estiver dentro dos limites.
- A criação e a mudança de reserva acontecem numa função do banco que trava o restaurante
  naquele dia durante a checagem e a gravação, para dois pedidos simultâneos não passarem do
  limite.
- **Bloqueios:** datas ou faixas fechadas para reserva (evento, feriado, casa fechada).
- **Reserva manual no Hub** segue as mesmas regras, mas Dona e Gerente podem passar do limite
  com um aviso (encaixe consciente). Grupo acima do máximo do bot é permitido no manual.

### Reservas: pelo WhatsApp

- O bot entende pedidos de reserva e coleta nome, número de pessoas, dia e horário, e
  observação opcional (aniversário, cadeirinha, área externa).
- Se cabe, confirma na hora e manda o resumo. Se não cabe, oferece até 3 horários livres mais
  próximos no mesmo dia (antes ou depois).
- Grupo acima do máximo, evento ou pedido fora das regras: passa para a equipe, com o motivo
  "reserva para grupo grande" ou equivalente.
- O cliente pode ver, mudar o horário ou cancelar pela mesma conversa as reservas que fez
  pelo bot com aquele telefone. A vaga volta na hora. Reservas lançadas pela equipe não são
  alteradas pelo bot: o pedido passa para a equipe. *(Decisão minha.)*
- Quando a conversa passa para a equipe (por exemplo, grupo grande), o bot fica em silêncio
  naquela conversa pelo período de pausa normal, inclusive para respostas ao lembrete; a
  equipe assume. *(Decisão minha.)*
- Para isso o bot deixa de ser uma chamada única à IA e passa a usar ferramentas (tool use):
  consultar disponibilidade, criar, mudar, cancelar e listar as reservas do próprio cliente.
  A IA nunca grava direto: as ferramentas chamam as funções do banco, que aplicam as regras.
- **Lembrete:** uma rotina a cada 15 minutos manda, umas 3 horas antes, "Te esperamos hoje às
  20h, mesa para 4. Se não puder vir, é só avisar aqui." Só para reservas feitas pelo
  WhatsApp, uma vez por reserva.

### Reservas: no Hub

```
Reservas · hoje, sex 12/12        [+ Nova reserva]   [Configurar]
19:00  ██████░░░░  18/30 lugares
       Ana · 4 · aniversário        (bot)   [chegou] [não veio] [cancelar]
       Pedro · 2                    (manual)
19:30  ████████░░  24/30
```

- **Agenda do dia** por faixa, com a ocupação, e navegação para outros dias.
- Cada reserva mostra nome, telefone, pessoas, observação, origem (bot ou manual) e situação;
  ações: chegou, não veio, cancelar, editar.
- Passada a tolerância sem "chegou", a reserva fica destacada como atrasada; a equipe marca
  "não veio" e a vaga é liberada.
- **Nova reserva manual** com a checagem de lotação na hora (mostra se cabe).
- **Configurar** abre as regras de lotação e os bloqueios.
- Tudo atualiza em tempo real para todos que estão com o Hub aberto.
- Para a etapa 3 (fila de espera): expor quantos lugares estão reservados em cada faixa, para
  a fila descontar.

## Decidido pelo dono

- App novo em React sobre o mesmo Supabase do bot; etapas na ordem acima.
- Login por e-mail e senha para Dona e Gerente, PIN para a equipe.
- Reservas confirmadas pelo bot sozinho, por lugares por faixa de horário, com limite de
  tamanho de grupo (acima vai para a equipe).
- Tolerância de 15 minutos, lembrete umas 3 horas antes, antecedência de 2 horas a 30 dias,
  e a fila descontando os lugares reservados.
- Aba do bot com status e reconexão por QR, indicadores, conversas, devolver ao bot e
  alertas de passagem.

## Deixado para quem constrói

- Rotas exatas da uazapi para status, QR Code de conexão e leitura de mensagem, isoladas no
  adaptador `uazapi.ts`.
- Como a Edge Function do PIN emite a sessão do Supabase.
- Bibliotecas de interface e de rotas do app, e a organização das pastas dentro de `aprile/app/`.
- Como agendar a rotina do lembrete (cron do Supabase ou equivalente).
- Formato das ferramentas da IA e o laço de tool use, seguindo o skill `claude-api`.
