// Gravação do histórico: `planejar` (puro) decide o que será gravado e o que vira pendência;
// `gravar` escreve pelo cliente de serviço, em lotes, e pode ser rodado de novo sem duplicar.
import type { SupabaseClient } from '@supabase/supabase-js'
import { ultimoDia } from '../../aprile/app/src/fin/dados.ts'
import { buildDre, type Conta, type MesDados, type ResultadoDre } from '../../aprile/app/src/fin/dre.ts'
import { normalizar } from '../../aprile/app/src/fin/sugestao.ts'
import {
  chaveTexto, ehAlvoDeVendas, ehFolhaDeVendas, folhasDoPlano, METODOS, type DadosPlanilha, type FolhaPlano, type Ligacao, type Periodo,
} from './ligacao.ts'
import { norm } from './leitores.ts'
import type { Pendencia } from './tipos.ts'

export interface EntryPlano {
  kind: 'entrada' | 'saida'
  amount_cents: number
  description: string
  account_id: string
  /** Nome do sócio (vira partner_id na gravação); só em folha de sócio. */
  socio: string | null
  competence_on: string
  /** null = conta a pagar (vence em due_on). */
  paid_on: string | null
  due_on?: string | null
  payment_method: string | null
}

export interface PratoPlano {
  nome: string
  categoria: string
  preco: number | null
  custo: number | null
  quantidade: number | null
  valorTotal: number | null
}

export interface PlanoGravacao {
  entries: EntryPlano[]
  vendas: { day: string; amount_cents: number }[]
  recorrentes: { description: string; account_id: string; amount_cents: number; due_day: number; starts_on: string }[]
  meses: { month: string; orders: number | null; ticket_salao_cents: number | null }[]
  cardapio: { periodo: Periodo; pratos: PratoPlano[] } | null
  aliases: { text_norm: string; account_id: string }[]
  socios: string[]
  pendencias: Pendencia[]
  /** Aba do mapa de vendas (para as pendências da gravação). */
  abaMapa: string
  /** Meses ('2026-06-01') em que a importação grava alguma coisa. */
  mesesAlvo: string[]
  periodo: Periodo | null
  lidas: number
  /** Linhas do livro deixadas de fora por caírem em mês resumido (o DRE da planilha já traz o mês inteiro). */
  livroNoResumo: number
  /** Linhas, dias e meses da planilha depois da data limite (`ate`), deixados de fora. */
  depoisDoLimite: number
}

const SEM_CATEGORIA = 'Sem categoria'
const mesDe = (dia: string): string => `${dia.slice(0, 7)}-01`

function proximoMes(dia: string): string {
  const y = Number(dia.slice(0, 4))
  const m = Number(dia.slice(5, 7))
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

/** Hoje no fuso do Brasil ('2026-12-10'). */
export function hojeBrasil(agora = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora)
}

/** Tira da planilha tudo o que é depois de `ate` (o mês seguinte já está sendo lançado no Hub). */
function cortarDepois(dados: DadosPlanilha, ate: string): { dados: DadosPlanilha; cortados: number } {
  let cortados = 0
  const manter = <T>(xs: T[], ok: (x: T) => boolean): T[] => xs.filter((x) => (ok(x) ? true : (cortados++, false)))
  const mapa = dados.mapa
    .map((m) => ({ ...m, dias: manter(m.dias, (d) => d.day <= ate) }))
    .filter((m) => m.month <= ate)
  return {
    dados: {
      ...dados,
      livro: manter(dados.livro, (l) => l.data <= ate),
      mapa,
      dre: manter(dados.dre, (m) => m.month <= ate),
      consumos: dados.consumos.map((c) => ({ ...c, itens: manter(c.itens, (i) => i.day <= ate) })),
    },
    cortados,
  }
}

export function planejar(entrada: { dados: DadosPlanilha; ligacao: Ligacao; contas: Conta[]; hoje?: string; ate?: string }): PlanoGravacao {
  const { ligacao, contas } = entrada
  const corte = entrada.ate ? cortarDepois(entrada.dados, entrada.ate) : { dados: entrada.dados, cortados: 0 }
  const dados = corte.dados
  const hoje = entrada.hoje ?? hojeBrasil()
  const folhas = folhasDoPlano(contas)
  const porNome = new Map(folhas.map((f) => [norm(f.name), f]))
  const porKind = (k: string): FolhaPlano | undefined => folhas.find((f) => f.ownPartnerKind === k)
  const pendencias: Pendencia[] = []
  const socios = new Set<string>()

  const resolverSocio = (folha: FolhaPlano, declarado: string | null | undefined, texto?: string, descricao?: string): string | null => {
    if (!folha.partnerKind) return null
    const doTexto = texto ? /^pr[oó]-?\s?labore\s+(.+)$/i.exec(texto.trim())?.[1]?.trim() : undefined
    const n = norm(folha.name)
    const doNome = ligacao.socios.find((s) => n.endsWith(norm(s)))
    // Último recurso: um único sócio citado na descrição da linha ("Pagamento pró-labore Marina").
    const palavras = descricao ? new Set(norm(descricao).split(/[^A-Za-z0-9]+/)) : new Set<string>()
    const citados = ligacao.socios.filter((s) => palavras.has(norm(s)))
    const daDescricao = citados.length === 1 ? citados[0] : null
    return declarado || doTexto || doNome || daDescricao || null
  }
  const entries: EntryPlano[] = []
  const nova = (e: EntryPlano) => {
    if (e.socio) socios.add(e.socio)
    entries.push(e)
  }

  // ---- livro caixa ----
  const classes = new Map(ligacao.classificacoes.map((c) => [chaveTexto(c.texto), c]))
  const metodo = (letra: string | null): string | null => {
    const v = letra ? ligacao.letras[letra.trim().toUpperCase()] : null
    return v && METODOS.includes(v) ? v : null
  }
  const resumidos = new Set(ligacao.mesesResumidos)
  let livroNoResumo = 0
  for (const it of dados.livro) {
    if (it.data && resumidos.has(mesDe(it.data))) {
      livroNoResumo++
      continue
    }
    const texto = (it.classificacao ?? '').trim()
    if (!texto) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Sem classificação', texto: it.descricao })
      continue
    }
    const cl = classes.get(chaveTexto(texto))
    if (!cl?.folha) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Classificação sem folha', texto })
      continue
    }
    const folha = porNome.get(norm(cl.folha))
    if (!folha) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Folha inexistente no plano', texto: cl.folha })
      continue
    }
    if (it.saida < 0 || it.entrada < 0) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Valor negativo', texto: it.descricao })
      continue
    }
    if (it.saida === 0 && it.entrada === 0) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Valor zero', texto: it.descricao })
      continue
    }
    if (ehFolhaDeVendas(folha)) {
      pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Venda no livro mapeada para Vendas', texto })
      continue
    }
    const socioOriginal = resolverSocio(folha, cl.socio, texto, it.descricao)
    for (const [kind, valor] of [['saida', it.saida], ['entrada', it.entrada]] as const) {
      if (valor <= 0) continue
      let destino = folha
      let socio = socioOriginal
      if (kind === 'entrada' && folha.ownPartnerKind === 'pro_labore') {
        const emp = porKind(ligacao.entradaProLaboreVira)
        if (!emp) {
          pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Plano sem folha de empréstimo do sócio', texto })
          continue
        }
        destino = emp
        socio = resolverSocio(emp, cl.socio, texto, it.descricao) ?? socioOriginal
      }
      if (destino.partnerKind && !socio) {
        pendencias.push({ aba: it.aba, linha: it.linha, motivo: 'Sócio não definido', texto })
        continue
      }
      // Pagamento agendado (data depois de hoje): entra como conta a pagar, vencendo nessa data.
      const pago = it.pagoEm ?? it.data
      const futuro = pago > hoje
      nova({
        kind, amount_cents: valor, description: it.descricao, account_id: destino.id, socio: destino.partnerKind ? socio : null,
        competence_on: it.data, paid_on: futuro ? null : pago, due_on: futuro ? pago : null, payment_method: metodo(it.letraForma),
      })
    }
  }

  // ---- meses resumidos: uma linha por linha-folha do DRE ----
  const abaDre = ligacao.abas.dre ?? 'DRE'
  const dreFolha = new Map(ligacao.dreLinhas.map((l) => [l.rotulo, l]))
  let lidasDre = 0
  for (const mes of dados.dre.filter((m) => ligacao.mesesResumidos.includes(m.month))) {
    const dia = ultimoDia(mes.month)
    for (const l of mes.linhas) {
      lidasDre++
      const lig = dreFolha.get(l.rotulo)
      if (ehAlvoDeVendas(lig?.folha)) continue // vendas por forma: vêm dos dias do mapa
      const folha = lig?.folha ? porNome.get(norm(lig.folha)) : undefined
      if (!folha) {
        pendencias.push({ aba: abaDre, linha: l.linha, motivo: 'Linha do DRE sem folha', texto: l.rotulo })
        continue
      }
      if (ehFolhaDeVendas(folha)) continue // as vendas vêm dos dias do mapa
      const socio = resolverSocio(folha, lig?.socio)
      if (folha.partnerKind && !socio) {
        pendencias.push({ aba: abaDre, linha: l.linha, motivo: 'Sócio não definido', texto: l.rotulo })
        continue
      }
      const receita = folha.group === 'receita' || folha.group === 'so_caixa'
      const entrou = receita ? l.cents > 0 : l.cents < 0
      nova({
        kind: entrou ? 'entrada' : 'saida', amount_cents: Math.abs(l.cents), description: 'Total do mês (planilha)',
        account_id: folha.id, socio: folha.partnerKind ? socio : null, competence_on: dia, paid_on: dia, payment_method: null,
      })
    }
  }

  // ---- consumo dos sócios ----
  const consumo = porKind('consumo_socio')
  let lidasConsumo = 0
  for (const c of dados.consumos) {
    const socio = ligacao.abas.consumos.find((x) => x.aba === c.aba)?.socio ?? null
    lidasConsumo += c.itens.length
    if (!consumo) {
      if (c.itens.length) pendencias.push({ aba: c.aba, linha: c.itens[0].linha, motivo: 'Plano sem folha de consumo dos sócios' })
      continue
    }
    for (const it of c.itens) {
      if (!socio) {
        pendencias.push({ aba: c.aba, linha: it.linha, motivo: 'Sócio não definido', texto: it.day })
        continue
      }
      if (it.cents <= 0) {
        pendencias.push({ aba: c.aba, linha: it.linha, motivo: 'Valor zero ou negativo', texto: it.day })
        continue
      }
      if (it.day > hoje) {
        pendencias.push({ aba: c.aba, linha: it.linha, motivo: 'Consumo com data futura', texto: it.day })
        continue
      }
      nova({
        kind: 'saida', amount_cents: it.cents, description: it.obs ?? 'Consumo', account_id: consumo.id, socio,
        competence_on: it.day, paid_on: it.day, payment_method: null,
      })
    }
  }

  // ---- vendas (todas do mapa) e meses ----
  const porDia = new Map<string, number>()
  for (const m of dados.mapa) for (const d of m.dias) porDia.set(d.day, (porDia.get(d.day) ?? 0) + d.cents)
  for (const [day, c] of [...porDia]) {
    // Dia ainda não aconteceu, ou com R$ 1,00 de marcador: não é venda.
    const motivo = day > hoje ? 'Venda em dia futuro' : c > 0 && c <= 100 ? 'Venda de R$ 1,00 ou menos (marcador)' : null
    if (!motivo) continue
    pendencias.push({ aba: ligacao.abas.mapa ?? 'mapa', linha: 0, motivo, texto: day })
    porDia.delete(day)
  }
  const vendas = [...porDia.entries()].filter(([, c]) => c > 0).sort((a, b) => a[0].localeCompare(b[0])).map(([day, amount_cents]) => ({ day, amount_cents }))
  const meses = dados.mapa
    .filter((m) => m.pedidos !== null || m.ticket !== null)
    .map((m) => ({ month: m.month, orders: m.pedidos, ticket_salao_cents: m.ticket }))

  // ---- período e recorrências ----
  const datas = [...entries.map((e) => e.competence_on), ...vendas.map((v) => v.day)].sort()
  const periodo = datas.length ? { inicio: datas[0], fim: datas[datas.length - 1] } : null
  const comecaEm = proximoMes(periodo?.fim ?? hoje)
  const fixos = new Map(ligacao.custoFixo.map((x) => [chaveTexto(x.descricao), x]))
  const recorrentes: PlanoGravacao['recorrentes'] = []
  for (const c of dados.custoFixo) {
    const lig = fixos.get(chaveTexto(c.descricao))
    const folha = lig?.folha ? porNome.get(norm(lig.folha)) : undefined
    const aba = ligacao.abas.custoFixo ?? 'custo fixo'
    if (!folha) {
      pendencias.push({ aba, linha: 0, motivo: 'Custo fixo sem folha', texto: c.descricao })
      continue
    }
    if (folha.partnerKind) {
      pendencias.push({ aba, linha: 0, motivo: 'Custo fixo em folha de sócio', texto: c.descricao })
      continue
    }
    if (c.cents <= 0) {
      pendencias.push({ aba, linha: 0, motivo: 'Valor zero ou negativo', texto: c.descricao })
      continue
    }
    recorrentes.push({ description: c.descricao, account_id: folha.id, amount_cents: c.cents, due_day: 10, starts_on: comecaEm })
  }

  // ---- cardápio ----
  let cardapio: PlanoGravacao['cardapio'] = null
  const abaCard = ligacao.abas.cardapio ?? 'cardápio'
  if (dados.cardapio.length) {
    const per = ligacao.abas.periodoCardapio
    if (!per) pendencias.push({ aba: abaCard, linha: 0, motivo: 'Período do cardápio não encontrado' })
    else {
      const vistos = new Set<string>()
      const pratos: PratoPlano[] = []
      for (const p of dados.cardapio) {
        const k = chaveTexto(p.nome)
        if (vistos.has(k)) {
          pendencias.push({ aba: abaCard, linha: p.linha, motivo: 'Prato repetido', texto: p.nome })
          continue
        }
        vistos.add(k)
        const cat = p.letraA && p.letraB ? ligacao.letrasCardapio[p.letraA.trim().toUpperCase()]?.[p.letraB.trim().toUpperCase()] : null
        if (!cat) pendencias.push({ aba: abaCard, linha: p.linha, motivo: 'Prato sem categoria', texto: p.nome })
        pratos.push({ nome: p.nome, categoria: cat || SEM_CATEGORIA, preco: p.preco, custo: p.custo, quantidade: p.quantidade, valorTotal: p.valorTotal })
      }
      cardapio = { periodo: per, pratos }
    }
  }

  // ---- apelidos a aprender: a folha escolhida difere da sugestão ----
  const aliases: PlanoGravacao['aliases'] = []
  for (const c of ligacao.classificacoes) {
    const folha = c.folha ? porNome.get(norm(c.folha)) : undefined
    const texto = normalizar(c.texto)
    if (folha && texto && norm(c.sugestao ?? '') !== norm(folha.name)) aliases.push({ text_norm: texto, account_id: folha.id })
  }

  const mesesAlvo = new Set<string>([...entries.map((e) => mesDe(e.competence_on)), ...vendas.map((v) => mesDe(v.day)), ...meses.map((m) => m.month)])
  return {
    entries, vendas, recorrentes, meses, cardapio, aliases, socios: [...socios].sort((a, b) => a.localeCompare(b)), pendencias,
    abaMapa: ligacao.abas.mapa ?? 'mapa', mesesAlvo: [...mesesAlvo].sort(), periodo,
    lidas: dados.livro.length + lidasDre + lidasConsumo + porDia.size, livroNoResumo, depoisDoLimite: corte.cortados,
  }
}

/** O que o Hub mostraria com esse plano: totais por folha (sinal de fin_month_totals) e o DRE de cada mês. */
export function totaisHub(plano: PlanoGravacao, contas: Conta[]): { dre: Map<string, ResultadoDre>; porFolha: Map<string, Map<string, number>> } {
  const grupo = new Map(contas.map((c) => [c.id, c.group]))
  const nome = new Map(contas.map((c) => [c.id, c.name]))
  const totais = new Map<string, Map<string, number>>()
  for (const e of plano.entries) {
    const mes = mesDe(e.competence_on)
    const g = grupo.get(e.account_id)
    const positivo = g === 'receita' || g === 'so_caixa' ? e.kind === 'entrada' : e.kind === 'saida'
    const m = totais.get(mes) ?? new Map<string, number>()
    m.set(e.account_id, (m.get(e.account_id) ?? 0) + (positivo ? e.amount_cents : -e.amount_cents))
    totais.set(mes, m)
  }
  const vendas = new Map<string, number>()
  for (const v of plano.vendas) vendas.set(mesDe(v.day), (vendas.get(mesDe(v.day)) ?? 0) + v.amount_cents)
  const dre = new Map<string, ResultadoDre>()
  const porFolha = new Map<string, Map<string, number>>()
  for (const mes of new Set([...totais.keys(), ...vendas.keys()])) {
    const dados: MesDados = {
      month: mes, totals: totais.get(mes) ?? new Map(), salesByMethod: { nao_informado: vendas.get(mes) ?? 0 },
      salesByChannel: { nao_informado: vendas.get(mes) ?? 0 }, staffCount: null, orders: null, ticketSalao: null, ticketDelivery: null,
    }
    dre.set(mes, buildDre(contas, dados, { semRetirada: false }).resultado)
    porFolha.set(mes, new Map([...dados.totals].map(([id, c]) => [nome.get(id) ?? id, c])))
  }
  return { dre, porFolha }
}

// ---------- gravação ----------

export class ErroGravacao extends Error {
  constructor(message: string, public escritos: Record<string, number>) {
    super(message)
    this.name = 'ErroGravacao'
  }
}

export class ErroMesFechado extends ErroGravacao {
  constructor(message: string, public meses: string[], escritos: Record<string, number> = {}) {
    super(message, escritos)
    this.name = 'ErroMesFechado'
  }
}

export interface ResultadoGravacao {
  importId: string
  escritos: Record<string, number>
  apagados: number
  /** Dias do mapa que não foram gravados (ex.: o dia já tem vendas digitadas no Hub). */
  pendencias: Pendencia[]
}

export const MOTIVO_VENDAS_DIGITADAS = 'Dia já tem vendas digitadas'

/** Dias do mapa que já têm vendas digitadas no Hub (sem import_id): a importação não mexe neles. */
export function pendenciasVendasDigitadas(plano: PlanoGravacao, digitados: Set<string>): Pendencia[] {
  return plano.vendas.filter((v) => digitados.has(v.day))
    .map((v) => ({ aba: plano.abaMapa, linha: 0, motivo: MOTIVO_VENDAS_DIGITADAS, texto: v.day }))
}

/** Dias com vendas que não vieram de importação (digitadas no Hub). */
export async function diasComVendasDigitadas(db: SupabaseClient, restaurantId: string): Promise<{ dias: Set<string>; erro: Erro | null }> {
  const dias = new Set<string>()
  for (let a = 0; ; a += 1000) {
    const r = await db.from('fin_sales_daily').select('day').eq('restaurant_id', restaurantId).is('import_id', null).order('id').range(a, a + 999) as Res
    if (r.error) return { dias, erro: r.error }
    const parte = (r.data as { day: string }[] | null) ?? []
    for (const v of parte) dias.add(v.day)
    if (parte.length < 1000) return { dias, erro: null }
  }
}

interface Erro { message: string; code?: string }
type Res = { data: unknown; error: Erro | null }
type Linha = Record<string, unknown>

const fmtMeses = (ms: string[]): string => ms.map((m) => m.slice(0, 7)).join(', ')
const resumoEscritos = (e: Record<string, number>): string => {
  const partes = Object.entries(e).filter(([, n]) => n > 0).map(([t, n]) => `${t}: ${n}`)
  return partes.length ? partes.join(', ') : 'nada'
}
const AVISO_REEXECUTAR = 'A importação pode rodar de novo (ela apaga o que veio de importação e regrava); não precisa desfazer nada à mão.'

export async function gravar(
  db: SupabaseClient,
  restaurantId: string,
  plano: PlanoGravacao,
  opts: { nomeArquivo: string; loteTam?: number; log?: (msg: string) => void },
): Promise<ResultadoGravacao> {
  const lote = opts.loteTam ?? 500
  const log = opts.log ?? (() => {})
  const escritos: Record<string, number> = {}
  const apagadosPor: Record<string, number> = {}
  const somar = (t: string, n: number) => { escritos[t] = (escritos[t] ?? 0) + n }

  const jaApagado = (): string => (Object.keys(apagadosPor).length ? `Já apagado da importação anterior: ${resumoEscritos(apagadosPor)}. ` : '')
  const falha = (etapa: string, e: Erro): never => {
    if (e.code === 'FIN01' || /mes_fechado/.test(e.message)) {
      throw new ErroMesFechado(
        `Mês fechado: o banco recusou a gravação (${etapa}). Reabra o mês no Hub e rode de novo. ${jaApagado()}Já escrito: ${resumoEscritos(escritos)}. ${AVISO_REEXECUTAR}`,
        [], escritos,
      )
    }
    throw new ErroGravacao(`Falha ao gravar ${etapa}: ${e.message}. ${jaApagado()}Já escrito: ${resumoEscritos(escritos)}. ${AVISO_REEXECUTAR}`, escritos)
  }
  const ok = async <T>(etapa: string, p: PromiseLike<Res>): Promise<T> => {
    const r = await p
    if (r.error) falha(etapa, r.error)
    return r.data as T
  }
  const emLotes = async (tabela: string, linhas: Linha[], gravarLote: (l: Linha[]) => PromiseLike<Res>, tam = lote) => {
    for (let i = 0; i < linhas.length; i += tam) {
      const parte = linhas.slice(i, i + tam)
      await ok(tabela, gravarLote(parte))
      somar(tabela, parte.length)
      if (tam === lote) log(`  ${tabela}: ${Math.min(i + tam, linhas.length)} de ${linhas.length}`)
    }
  }
  const lerTodos = async <T extends Linha>(etapa: string, consulta: (a: number, b: number) => PromiseLike<Res>): Promise<T[]> => {
    const out: T[] = []
    for (let a = 0; ; a += 1000) {
      const parte = await ok<T[]>(etapa, consulta(a, a + 999))
      out.push(...parte)
      if (parte.length < 1000) return out
    }
  }

  // 1. Antes de apagar qualquer coisa: nenhum mês que a importação toca (agora ou antes) pode estar fechado.
  const anteriores = await ok<{ id: string }[]>('importações anteriores', db.from('fin_imports').select('id').eq('restaurant_id', restaurantId).eq('kind', 'historico'))
  const idsAntigos = anteriores.map((x) => x.id)
  const mesesAntigos = new Set<string>()
  if (idsAntigos.length) {
    const ent = await lerTodos<{ competence_on: string }>('meses antigos', (a, b) =>
      db.from('fin_entries').select('competence_on').eq('restaurant_id', restaurantId).in('import_id', idsAntigos).order('id').range(a, b))
    const ven = await lerTodos<{ day: string }>('meses antigos', (a, b) =>
      db.from('fin_sales_daily').select('day').eq('restaurant_id', restaurantId).in('import_id', idsAntigos).order('id').range(a, b))
    for (const e of ent) mesesAntigos.add(mesDe(e.competence_on))
    for (const v of ven) mesesAntigos.add(mesDe(v.day))
  }
  const fechados = await ok<{ month: string }[]>('meses fechados', db.from('fin_months').select('month').eq('restaurant_id', restaurantId).not('closed_at', 'is', null))
  const fechadosSet = new Set(fechados.map((m) => m.month))
  const bloqueados = [...new Set([...plano.mesesAlvo, ...mesesAntigos])].filter((m) => fechadosSet.has(m)).sort()
  if (bloqueados.length) {
    throw new ErroMesFechado(
      `Mês fechado: ${fmtMeses(bloqueados)}. Nada foi apagado nem gravado. Reabra esses meses no Hub (ou tire-os da planilha) e rode de novo.`,
      bloqueados,
    )
  }

  // Dias com vendas digitadas no Hub ficam como estão: o dia do mapa não é gravado e vira pendência.
  const digitados = await diasComVendasDigitadas(db, restaurantId)
  if (digitados.erro) falha('vendas já digitadas', digitados.erro)
  const pendencias = pendenciasVendasDigitadas(plano, digitados.dias)
  const vendas = plano.vendas.filter((v) => !digitados.dias.has(v.day))

  // 2. Apaga só o que veio de importações anteriores deste restaurante.
  let apagados = 0
  if (idsAntigos.length) {
    for (const [tabela, extra] of [['menu_sales', null], ['fin_sales_daily', null], ['fin_entries', 'importacao']] as const) {
      let q = db.from(tabela).delete().eq('restaurant_id', restaurantId).in('import_id', idsAntigos)
      if (extra) q = q.eq('origin', extra)
      const apagadas = await ok<unknown>(`limpeza de ${tabela}`, q.select('id'))
      const n = Array.isArray(apagadas) ? apagadas.length : 0
      apagados += n
      apagadosPor[tabela] = n
    }
    log(`  apagado da importação anterior: ${apagados} linhas`)
  }

  // 3. Registro da importação.
  const imp = await ok<{ id: string }>('registro da importação', db.from('fin_imports').insert({
    restaurant_id: restaurantId, kind: 'historico', file_name: opts.nomeArquivo,
    period_start: plano.periodo?.inicio ?? null, period_end: plano.periodo?.fim ?? null,
    rows_read: plano.lidas, rows_written: 0, rows_pending: plano.pendencias.length + pendencias.length,
  }).select('id').single())
  const importId = imp.id

  // 4. Sócios que ainda não existem.
  const existentes = await ok<{ id: string; name: string }[]>('sócios', db.from('fin_partners').select('id,name').eq('restaurant_id', restaurantId))
  const socioId = new Map(existentes.map((s) => [norm(s.name), s.id]))
  const novos = plano.socios.filter((s) => !socioId.has(norm(s)))
  if (novos.length) {
    const criados = await ok<{ id: string; name: string }[]>('sócios', db.from('fin_partners').insert(novos.map((name) => ({ restaurant_id: restaurantId, name }))).select('id,name'))
    for (const s of criados) socioId.set(norm(s.name), s.id)
    somar('fin_partners', criados.length)
  }

  // 5. Lançamentos, vendas, recorrências, meses.
  await emLotes('fin_entries', plano.entries.map((e) => ({
    restaurant_id: restaurantId, kind: e.kind, amount_cents: e.amount_cents, description: e.description, account_id: e.account_id,
    partner_id: e.socio ? (socioId.get(norm(e.socio)) ?? null) : null, competence_on: e.competence_on, paid_on: e.paid_on, due_on: e.due_on ?? null,
    payment_method: e.payment_method, status: 'confirmado', origin: 'importacao', import_id: importId,
  })), (l) => db.from('fin_entries').insert(l))

  await emLotes('fin_sales_daily', vendas.map((v) => ({
    restaurant_id: restaurantId, day: v.day, payment_method: 'nao_informado', channel: 'nao_informado', amount_cents: v.amount_cents, import_id: importId,
  })), (l) => db.from('fin_sales_daily').insert(l))

  if (plano.recorrentes.length) {
    const atuais = await ok<{ description: string; account_id: string; amount_cents: number }[]>(
      'fin_recurring', db.from('fin_recurring').select('description,account_id,amount_cents').eq('restaurant_id', restaurantId))
    const chave = (d: string, a: string, c: number) => `${chaveTexto(d)}|${a}|${c}`
    const jaTem = new Set(atuais.map((x) => chave(x.description, x.account_id, Number(x.amount_cents))))
    const faltam = plano.recorrentes.filter((r) => !jaTem.has(chave(r.description, r.account_id, r.amount_cents)))
    await emLotes('fin_recurring', faltam.map((r) => ({ restaurant_id: restaurantId, ...r, active: true })), (l) => db.from('fin_recurring').insert(l))
  }

  // Um upsert por mês, só com as colunas que o mapa trouxe: não zera o que foi digitado à mão.
  await emLotes('fin_months', plano.meses.map((m) => ({
    restaurant_id: restaurantId, month: m.month,
    ...(m.orders !== null && { orders: m.orders }),
    ...(m.ticket_salao_cents !== null && { ticket_salao_cents: m.ticket_salao_cents }),
  })), (l) => db.from('fin_months').upsert(l, { onConflict: 'restaurant_id,month' }), 1)

  // 6. Cardápio.
  if (plano.cardapio) {
    const { periodo, pratos } = plano.cardapio
    const itens = await ok<{ id: string; name: string }[]>('menu_items', db.from('menu_items').select('id,name').eq('restaurant_id', restaurantId))
    const itemId = new Map(itens.map((i) => [chaveTexto(i.name), i.id]))
    const faltam = pratos.filter((p) => !itemId.has(chaveTexto(p.nome)))
    for (let i = 0; i < faltam.length; i += lote) {
      const parte = faltam.slice(i, i + lote)
      const criados = await ok<{ id: string; name: string }[]>('menu_items',
        db.from('menu_items').insert(parte.map((p) => ({ restaurant_id: restaurantId, name: p.nome, category: p.categoria }))).select('id,name'))
      for (const c of criados) itemId.set(chaveTexto(c.name), c.id)
      somar('menu_items', parte.length)
    }
    await emLotes('menu_item_prices',
      pratos.filter((p) => p.preco !== null).map((p) => ({ item_id: itemId.get(chaveTexto(p.nome)), since: periodo.inicio, price_cents: p.preco, cost_cents: p.custo })),
      (l) => db.from('menu_item_prices').upsert(l, { onConflict: 'item_id,since' }))
    await emLotes('menu_sales',
      pratos.filter((p) => p.quantidade !== null).map((p) => ({
        restaurant_id: restaurantId, item_id: itemId.get(chaveTexto(p.nome)), period_start: periodo.inicio, period_end: periodo.fim,
        quantity: Math.round(p.quantidade ?? 0), amount_cents: p.valorTotal ?? 0, import_id: importId,
      })),
      (l) => db.from('menu_sales').insert(l))
  }

  // 7. Apelidos aprendidos e contagem da importação.
  await emLotes('fin_aliases', plano.aliases.map((a) => ({ restaurant_id: restaurantId, ...a })),
    (l) => db.from('fin_aliases').upsert(l, { onConflict: 'restaurant_id,text_norm' }))
  await ok('registro da importação', db.from('fin_imports').update({ rows_written: (escritos.fin_entries ?? 0) + (escritos.fin_sales_daily ?? 0) }).eq('id', importId))

  return { importId, escritos, apagados, pendencias }
}
