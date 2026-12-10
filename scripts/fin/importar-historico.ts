// Importa o histórico financeiro de um restaurante (planilhas) para o Hub, em dois passos.
// Uso (com SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY definidos):
//   npx tsx scripts/fin/importar-historico.ts ler --restaurante <id> --arquivo planilha.xlsx --saida ../trabalho/ [--ano 2026]
//     (a saída precisa ficar fora do repositório; --forcar grava dentro assim mesmo)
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
import { conferir } from './conferir.ts'
import { carregarPlano } from './plano-db.ts'
import { diasComVendasDigitadas, ErroGravacao, gravar, pendenciasVendasDigitadas, planejar, totaisHub } from './gravar.ts'
import {
  csvPendencias, dentroDoRepositorio, detectarAbasPorConteudo, erroSaidaNoRepositorio, lerPlanilha, montarLigacao,
  pendenciasDeVendas, resumoPendencias, type Ligacao,
} from './ligacao.ts'
import type { Pendencia } from './tipos.ts'

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const AVISO_REPO = 'Use uma pasta fora do repositório: são dados da cliente.'

const reais = (c: number): string => `${c < 0 ? '-' : ''}R$ ${(Math.abs(c) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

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
  const recusa = erroSaidaNoRepositorio(saida, RAIZ, !!v.forcar)
  if (recusa) {
    console.error(recusa)
    process.exit(1)
  }
  if (dentroDoRepositorio(saida, RAIZ)) console.warn(`ATENÇÃO: ${AVISO_REPO}`)
  const wb = await abrir(String(v.arquivo))
  let abas = detectarAbasPorConteudo(wb, v.ano ? Number(v.ano) : undefined)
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
  const ate = v.ate ? String(v.ate) : undefined
  if (ate && !/^\d{4}-\d{2}-\d{2}$/.test(ate)) throw new Error('--ate precisa ser uma data AAAA-MM-DD')
  const plano = planejar({ dados, ligacao, contas, ate })
  const digitados = await diasComVendasDigitadas(db, String(v.restaurante))
  if (digitados.erro) throw new Error(`Não foi possível ler as vendas já digitadas: ${digitados.erro.message}`)
  const pendencias = [...dados.pendencias, ...pendenciasDeVendas(dados), ...plano.pendencias, ...pendenciasVendasDigitadas(plano, digitados.dias)]

  console.log(`${v.confirmar ? 'Gravando' : 'Simulação (nada será gravado; use --confirmar)'}:`)
  console.log(`  lançamentos: ${plano.entries.length}`)
  const vendasAGravar = plano.vendas.filter((x) => !digitados.dias.has(x.day)).length
  console.log(`  vendas diárias (do mapa): ${vendasAGravar}${vendasAGravar < plano.vendas.length ? ' (dias já digitados no Hub ficam de fora)' : ''}`)
  console.log(`  meses resumidos: ${ligacao.mesesResumidos.length}${plano.livroNoResumo ? ` (${plano.livroNoResumo} linhas do livro nesses meses ficam de fora: o DRE já traz o mês inteiro)` : ''}`)
  console.log(`  recorrências: ${plano.recorrentes.length}; meses com pedidos/ticket: ${plano.meses.length}`)
  console.log(`  cardápio: ${plano.cardapio ? `${plano.cardapio.pratos.length} pratos` : 'nada'}; sócios usados: ${plano.socios.join(', ') || '—'}`)
  console.log(`  apelidos a aprender: ${plano.aliases.length}`)
  if (plano.periodo) console.log(`  período: ${plano.periodo.inicio} a ${plano.periodo.fim}`)
  if (ate) console.log(`  até ${ate}: ${plano.depoisDoLimite} linhas/dias/meses da planilha depois disso ficam de fora`)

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
    ano: { type: 'string' }, ate: { type: 'string' }, confirmar: { type: 'boolean' }, forcar: { type: 'boolean' },
  },
})
const comando = positionals[0]
const faltando = (nomes: string[]) => nomes.filter((n) => !values[n as keyof typeof values])
const exigidos = comando === 'ler' ? ['restaurante', 'arquivo', 'saida'] : comando === 'importar' ? ['restaurante', 'arquivo', 'ligacao'] : null
if (!exigidos || faltando(exigidos).length) {
  console.error(exigidos ? `Faltou: ${faltando(exigidos).map((n) => `--${n}`).join(', ')}` : 'Uso: importar-historico.ts ler|importar --restaurante <id> --arquivo planilha.xlsx (--saida pasta | --ligacao ligacao.json [--ate AAAA-MM-DD] [--confirmar])')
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
