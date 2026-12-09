// Importa o histórico financeiro de um restaurante (planilhas) para o Hub, em dois passos.
// Uso (com SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY definidos):
//   npx tsx scripts/fin/importar-historico.ts ler --restaurante <id> --arquivo planilha.xlsx --saida ../trabalho/ [--ano 2026]
//   npx tsx scripts/fin/importar-historico.ts importar --restaurante <id> --arquivo planilha.xlsx \
//     --ligacao ../trabalho/ligacao.json [--confirmar]
// `ler` escreve ligacao.json e pendencias.csv; revise a ligação e rode `importar`. Sem --confirmar, só mostra
// o que seria gravado e a conferência com o DRE da planilha.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import ExcelJS from 'exceljs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { contasDeDb, type ContaDb } from '../../aprile/app/src/fin/dados.ts'
import { conferir } from './conferir.ts'
import { ErroGravacao, gravar, planejar, totaisHub } from './gravar.ts'
import {
  anoDosDados, csvPendencias, dadosVazios, dentroDoRepositorio, detectarAbas, lerPlanilha, montarLigacao,
  pendenciasDeVendas, resumoPendencias, type Ligacao, type PlanoRestaurante,
} from './ligacao.ts'
import { lerLivroCaixa } from './leitores.ts'
import type { Pendencia } from './tipos.ts'

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const AVISO_REPO = 'Use uma pasta fora do repositório: são dados da cliente.'

const reais = (c: number): string => `${c < 0 ? '-' : ''}R$ ${(Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function todas<T>(db: SupabaseClient, tabela: string, cols: string, rid: string): Promise<T[]> {
  const out: T[] = []
  for (let a = 0; ; a += 1000) {
    const { data, error } = await db.from(tabela).select(cols).eq('restaurant_id', rid).order('id').range(a, a + 999)
    if (error) throw new Error(`${tabela}: ${error.message}`)
    out.push(...(data as unknown as T[]))
    if (!data || data.length < 1000) return out
  }
}

async function carregarPlano(db: SupabaseClient, rid: string): Promise<PlanoRestaurante> {
  const contas = await todas<ContaDb & { active: boolean }>(db, 'fin_accounts', 'id,parent_id,level,name,dre_group,partner_kind,sort,active', rid)
  if (!contas.length) throw new Error('Esse restaurante não tem plano de contas (confira o id do restaurante).')
  const aliases = await todas<{ text_norm: string; account_id: string }>(db, 'fin_aliases', 'text_norm,account_id', rid).catch(() => [])
  const socios = await todas<{ id: string; name: string }>(db, 'fin_partners', 'id,name', rid)
  return {
    contas: contasDeDb(contas.filter((c) => c.active)),
    aliases: new Map(aliases.map((a) => [a.text_norm, a.account_id])),
    socios,
  }
}

function escreverPendencias(pasta: string, pendencias: Pendencia[]): void {
  writeFileSync(join(pasta, 'pendencias.csv'), csvPendencias(pendencias))
  console.log(`\nPendências: ${pendencias.length} (pendencias.csv em ${pasta})`)
  for (const l of resumoPendencias(pendencias)) console.log(`  ${l}`)
}

async function abrir(arquivo: string): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(arquivo)
  return wb
}

async function ler(db: SupabaseClient, v: Record<string, string | boolean | undefined>): Promise<void> {
  const saida = resolve(String(v.saida))
  if (dentroDoRepositorio(saida, RAIZ)) console.warn(`ATENÇÃO: ${AVISO_REPO}`)
  const wb = await abrir(String(v.arquivo))
  let abas = detectarAbas(wb.worksheets.map((w) => w.name), v.ano ? Number(v.ano) : new Date().getFullYear())
  if (!v.ano && abas.livro) {
    const ws = wb.getWorksheet(abas.livro)
    if (ws) abas = { ...abas, anoMapa: anoDosDados({ ...dadosVazios(), livro: lerLivroCaixa(ws).itens }) }
  }
  const dados = lerPlanilha(wb, abas)
  abas = { ...abas, periodoCardapio: dados.periodoCardapio }
  const plano = await carregarPlano(db, String(v.restaurante))
  const ligacao = montarLigacao(dados, abas, plano)
  mkdirSync(saida, { recursive: true })
  writeFileSync(join(saida, 'ligacao.json'), `${JSON.stringify(ligacao, null, 2)}\n`)
  console.log(`Abas: livro=${abas.livro ?? '—'} mapa=${abas.mapa ?? '—'} DRE=${abas.dre ?? '—'} custo fixo=${abas.custoFixo ?? '—'} cardápio=${abas.cardapio ?? '—'} consumo=${abas.consumos.map((c) => c.aba).join(', ') || '—'} (ano do mapa: ${abas.anoMapa})`)
  console.log(`Livro caixa: ${dados.livro.length} linhas; mapa: ${dados.mapa.length} meses; DRE: ${dados.dre.length} meses (resumidos: ${ligacao.mesesResumidos.join(', ') || 'nenhum'})`)
  const semFolha = ligacao.classificacoes.filter((c) => !c.folha)
  console.log(`Classificações: ${ligacao.classificacoes.length}, sem folha ainda: ${semFolha.length}`)
  console.log(`Linhas do DRE: ${ligacao.dreLinhas.length}, sem folha: ${ligacao.dreLinhas.filter((c) => !c.folha).length}; custo fixo: ${ligacao.custoFixo.length}, sem folha: ${ligacao.custoFixo.filter((c) => !c.folha).length}`)
  const sem = Object.entries(ligacao.letras).filter(([, f]) => f === null).map(([l]) => `${l} (${ligacao.letrasContagem[l] ?? 0})`)
  if (sem.length) console.log(`Letras de pagamento sem forma: ${sem.join(', ')}`)
  console.log(`Escreveu ligacao.json em ${saida}. Preencha "folha" (copie de "sugestao" quando estiver certa), as categorias do cardápio e os sócios.`)
  escreverPendencias(saida, [...dados.pendencias, ...pendenciasDeVendas(dados)])
}

async function importar(db: SupabaseClient, v: Record<string, string | boolean | undefined>): Promise<void> {
  const caminhoLigacao = resolve(String(v.ligacao))
  const ligacao = JSON.parse(readFileSync(caminhoLigacao, 'utf8')) as Ligacao
  if (!ligacao?.abas || !Array.isArray(ligacao.classificacoes)) throw new Error('ligacao.json inválido (rode `ler` de novo).')
  const pasta = dirname(caminhoLigacao)
  if (dentroDoRepositorio(pasta, RAIZ)) console.warn(`ATENÇÃO: ${AVISO_REPO}`)
  const wb = await abrir(String(v.arquivo))
  const dados = lerPlanilha(wb, ligacao.abas)
  const { contas } = await carregarPlano(db, String(v.restaurante))
  const plano = planejar({ dados, ligacao, contas })
  const pendencias = [...dados.pendencias, ...pendenciasDeVendas(dados), ...plano.pendencias]

  console.log(`${v.confirmar ? 'Gravando' : 'Simulação (nada será gravado; use --confirmar)'}:`)
  console.log(`  lançamentos: ${plano.entries.length}`)
  console.log(`  vendas diárias (do mapa): ${plano.vendas.length}`)
  console.log(`  meses resumidos: ${ligacao.mesesResumidos.length}`)
  console.log(`  recorrências: ${plano.recorrentes.length}; meses com pedidos/ticket: ${plano.meses.length}`)
  console.log(`  cardápio: ${plano.cardapio ? `${plano.cardapio.pratos.length} pratos` : 'nada'}; sócios usados: ${plano.socios.join(', ') || '—'}`)
  console.log(`  apelidos a aprender: ${plano.aliases.length}`)
  if (plano.periodo) console.log(`  período: ${plano.periodo.inicio} a ${plano.periodo.fim}`)

  const { dre, porFolha } = totaisHub(plano, contas)
  const dif = conferir(dre, dados.dre, ligacao, { contas, porFolha })
  console.log(`\nConferência com o DRE da planilha: ${dif.length ? `${dif.length} diferenças` : 'sem diferenças'}`)
  for (const d of dif.slice(0, 60)) {
    console.log(`  ${d.month.slice(0, 7)}  ${d.linha}: planilha ${reais(d.planilha)}, Hub ${reais(d.hub)}, diferença ${reais(d.diferenca)}`)
  }
  if (dif.length > 60) console.log(`  … e mais ${dif.length - 60}`)
  escreverPendencias(pasta, pendencias)

  if (!v.confirmar) return
  try {
    const r = await gravar(db, String(v.restaurante), plano, { nomeArquivo: basename(String(v.arquivo)), log: (m) => console.log(m) })
    console.log(`\nPronto. Importação ${r.importId}: ${Object.entries(r.escritos).map(([t, n]) => `${t} ${n}`).join(', ')}; apagado da importação anterior: ${r.apagados}.`)
  } catch (e) {
    if (e instanceof ErroGravacao) {
      console.error(`\n${e.message}`)
      process.exit(1)
    }
    throw e
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    restaurante: { type: 'string' }, arquivo: { type: 'string' }, saida: { type: 'string' }, ligacao: { type: 'string' },
    ano: { type: 'string' }, confirmar: { type: 'boolean' },
  },
})
const comando = positionals[0]
const faltando = (nomes: string[]) => nomes.filter((n) => !values[n as keyof typeof values])
const exigidos = comando === 'ler' ? ['restaurante', 'arquivo', 'saida'] : comando === 'importar' ? ['restaurante', 'arquivo', 'ligacao'] : null
if (!exigidos || faltando(exigidos).length) {
  console.error(exigidos ? `Faltou: ${faltando(exigidos).map((n) => `--${n}`).join(', ')}` : 'Uso: importar-historico.ts ler|importar --restaurante <id> --arquivo planilha.xlsx (--saida pasta | --ligacao ligacao.json [--confirmar])')
  process.exit(1)
}
const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}
const db = createClient(url, key, { auth: { persistSession: false } })
await (comando === 'ler' ? ler(db, values) : importar(db, values))
