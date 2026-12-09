// Importação idempotente de documentos de NF-e (spec: "A nota", "Da nota para lançamentos", "Cancelamento").
import { sugerirContaBot } from '../finbot/conta.ts'
import { parcelasDaNota } from './lancamentos.ts'
import type { NfeStore } from './store.ts'
import { lerDocumento, type Nota } from './xml.ts'

export type ResultadoImportacao =
  | { status: 'lancada'; parcelas: number; nfeId: string }
  | { status: 'ja_existia' }
  | { status: 'recusada_cnpj' }
  | { status: 'nao_nfe' }
  | { status: 'cancelamento' }
  | { status: 'resumo'; chave: string }

const MOTIVO_CNPJ = 'Nota de outro CNPJ'
const MOTIVO_MES_FECHADO = 'Mês fechado.'

export interface ParamsImportacao {
  restaurantId: string
  xml: string
  origem: 'xml' | 'sefaz'
  store: NfeStore
  log: (e: string, d: Record<string, unknown>) => void
}

export async function importarDocumento(p: ParamsImportacao): Promise<ResultadoImportacao> {
  const doc = lerDocumento(p.xml)
  switch (doc.tipo) {
    case 'outro':
      return { status: 'nao_nfe' }
    case 'resumo': {
      const existente = await p.store.notaPorChave(p.restaurantId, doc.chave)
      if (existente) return { status: 'ja_existia' }
      await p.store.inserirNota({
        restaurantId: p.restaurantId, chave: doc.chave, numero: null, serie: null, emitidaEm: doc.emitidaEm,
        emitenteCnpj: doc.emitenteCnpj, emitenteNome: doc.emitenteNome, valorCents: doc.valorCents,
        situacao: 'resumo', motivo: null, origem: p.origem, xmlPath: null, alertaDispensado: false, canceladaEm: null,
      })
      p.log('nfe_resumo', { restaurantId: p.restaurantId, chave: doc.chave })
      return { status: 'resumo', chave: doc.chave }
    }
    case 'cancelamento':
      return cancelar(p, doc.chave, doc.em)
    case 'nfe':
      return lancarNota(p, doc.nota)
  }
}

async function cancelar(p: ParamsImportacao, chave: string, em: string): Promise<ResultadoImportacao> {
  const { store, restaurantId } = p
  const nota = await store.notaPorChave(restaurantId, chave)
  if (!nota) {
    // Chave desconhecida: guarda como cancelada para que o XML que chegar depois não seja lançado.
    await store.inserirNota({
      restaurantId, chave, numero: null, serie: null, emitidaEm: null, emitenteCnpj: null, emitenteNome: null,
      valorCents: null, situacao: 'cancelada', motivo: null, origem: p.origem, xmlPath: null,
      alertaDispensado: true, canceladaEm: em,
    })
    p.log('nfe_cancelada', { restaurantId, chave, conhecida: false })
    return { status: 'cancelamento' }
  }
  if (nota.situacao === 'cancelada' || nota.situacao === 'recusada') return { status: 'cancelamento' }

  const status = await store.statusDosLancamentos(nota.id)
  const aprovada = status.includes('confirmado')
  let motivo = nota.motivo
  if (status.includes('a_conferir')) {
    const { mesFechado } = await store.descartarAConferir(nota.id)
    if (mesFechado) motivo = MOTIVO_MES_FECHADO
  }
  // O alerta "cancelada depois de aprovada" só existe quando algum lançamento já foi confirmado.
  await store.atualizarNota(nota.id, { situacao: 'cancelada', canceladaEm: em, alertaDispensado: !aprovada, motivo })
  p.log('nfe_cancelada', { restaurantId, chave, conhecida: true, aprovada })
  return { status: 'cancelamento' }
}

async function lancarNota(p: ParamsImportacao, nota: Nota): Promise<ResultadoImportacao> {
  const { store, restaurantId } = p
  const existente = await store.notaPorChave(restaurantId, nota.chave)
  if (existente?.situacao === 'lancada' || existente?.situacao === 'cancelada') return { status: 'ja_existia' }
  if (existente?.situacao === 'recusada') return { status: 'recusada_cnpj' }

  const restaurante = await store.restaurante(restaurantId)
  if (!restaurante) throw new Error('restaurante não existe')
  const campos = {
    numero: nota.numero, serie: nota.serie, emitidaEm: nota.emitidaEm, emitenteCnpj: nota.emitenteCnpj,
    emitenteNome: nota.emitenteNome, valorCents: nota.valorCents, origem: p.origem,
  }

  if (!restaurante.cnpj || nota.destCnpj !== restaurante.cnpj) {
    if (existente) await store.atualizarNota(existente.id, { ...campos, situacao: 'recusada', motivo: MOTIVO_CNPJ })
    else {
      await store.inserirNota({
        restaurantId, chave: nota.chave, ...campos, situacao: 'recusada', motivo: MOTIVO_CNPJ,
        xmlPath: null, alertaDispensado: false, canceladaEm: null,
      })
    }
    p.log('nfe_recusada', { restaurantId, chave: nota.chave })
    return { status: 'recusada_cnpj' }
  }

  const xmlPath = `${restaurantId}/nfe/${nota.chave}.xml`
  await store.salvarXml(xmlPath, p.xml)
  // A nota fica 'resumo' até todas as parcelas terem sido tentadas: se algo cair no meio, reenviar completa o que faltou.
  const nfeId = existente
    ? existente.id
    : (await store.inserirNota({
        restaurantId, chave: nota.chave, ...campos, situacao: 'resumo', motivo: null,
        xmlPath, alertaDispensado: false, canceladaEm: null,
      })).id
  if (existente) await store.atualizarNota(nfeId, { ...campos, xmlPath })
  await store.gravarItens(nfeId, nota.itens)

  const { contas, aliases, historico } = await store.classificacao(restaurantId)
  const accountId = sugerirContaBot({
    fornecedor: nota.emitenteNome, descricao: `NF ${nota.numero} — ${nota.emitenteNome}`, kind: 'saida', aliases, historico, contas,
  })
  const jaLigadas = new Set(await store.parcelasLigadas(nfeId))
  const criados: string[] = []
  let mesFechado = false
  for (const parcela of parcelasDaNota(nota)) {
    if (jaLigadas.has(parcela.parcela)) continue
    const duplicateOf = await store.findDuplicate({
      restaurantId, kind: 'saida', amountCents: parcela.amountCents, data: parcela.competenceOn, ignorar: criados,
    })
    const r = await store.insertEntry({
      restaurantId, kind: 'saida', amountCents: parcela.amountCents, description: parcela.description,
      supplier: nota.emitenteNome, accountId, competenceOn: parcela.competenceOn, dueOn: parcela.dueOn,
      paidOn: parcela.paidOn, paymentMethod: parcela.paymentMethod, receiptPath: xmlPath,
      status: 'a_conferir', origin: 'sefaz',
    })
    if ('erro' in r) {
      if (r.erro === 'mes_fechado') {
        mesFechado = true
        continue
      }
      p.log('nfe_insert_falhou', { restaurantId, chave: nota.chave, parcela: parcela.parcela, detalhe: r.detalhe ?? null })
      throw new Error('insert falhou')
    }
    criados.push(r.id)
    await store.ligarLancamento(nfeId, r.id, parcela.parcela, duplicateOf)
  }

  await store.atualizarNota(nfeId, { situacao: 'lancada', motivo: mesFechado ? MOTIVO_MES_FECHADO : null })
  p.log('nfe_lancada', { restaurantId, chave: nota.chave, nfeId, parcelas: criados.length })
  return { status: 'lancada', parcelas: criados.length, nfeId }
}

export function textoResultado(r: ResultadoImportacao): string {
  switch (r.status) {
    case 'lancada':
      return r.parcelas > 1 ? `Lançada (${r.parcelas} parcelas)` : 'Lançada'
    case 'ja_existia':
      return 'Já estava no Hub'
    case 'recusada_cnpj':
      return 'Recusada: nota de outro CNPJ'
    case 'nao_nfe':
      return 'Não é uma NF-e'
    case 'cancelamento':
      return 'Cancelamento registrado'
    case 'resumo':
      return 'Resumo registrado'
  }
}
