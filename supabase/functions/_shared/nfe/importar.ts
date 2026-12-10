// Importação idempotente de documentos de NF-e (spec: "A nota", "Da nota para lançamentos", "Cancelamento").
import { contaPelosItens } from './conta-ncm.ts'
import { sugerirContaBot } from '../finbot/conta.ts'
import { parcelasDaNota } from './lancamentos.ts'
import { codigoDeDado, ErroDocumento, type NfeStore } from './store.ts'
import { lerDocumento, type Nota } from './xml.ts'

export type ResultadoImportacao =
  | { status: 'lancada'; parcelas: number; nfeId: string }
  | { status: 'ja_existia' }
  | { status: 'recusada_cnpj' }
  | { status: 'nao_nfe' }
  | { status: 'cancelamento' }
  | { status: 'resumo'; chave: string }
  | { status: 'mes_fechado' }

const MOTIVO_CNPJ = 'Nota de outro CNPJ'
const MOTIVO_MES_FECHADO = 'Mês fechado.'
const MOTIVO_SEM_VALOR = 'Parcela sem valor não lançada.'

export interface ParamsImportacao {
  restaurantId: string
  xml: string
  origem: 'xml' | 'sefaz'
  store: NfeStore
  log: (e: string, d: Record<string, unknown>) => void
  /** Relógio (para a reserva da nota); padrão: agora. */
  agora?: () => Date
}

export async function importarDocumento(p: ParamsImportacao): Promise<ResultadoImportacao> {
  const doc = lerDocumento(p.xml)
  switch (doc.tipo) {
    case 'outro':
      return { status: 'nao_nfe' }
    case 'resumo': {
      const existente = await p.store.notaPorChave(p.restaurantId, doc.chave)
      if (existente) return { status: 'ja_existia' }
      const nova = await p.store.inserirNota({
        restaurantId: p.restaurantId, chave: doc.chave, numero: null, serie: null, emitidaEm: doc.emitidaEm,
        emitenteCnpj: doc.emitenteCnpj, emitenteNome: doc.emitenteNome, valorCents: doc.valorCents,
        situacao: 'resumo', motivo: null, origem: p.origem, xmlPath: null, alertaDispensado: false, canceladaEm: null,
      })
      if (!nova) return { status: 'ja_existia' } // outra importação gravou a chave antes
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
    const nova = await store.inserirNota({
      restaurantId, chave, numero: null, serie: null, emitidaEm: null, emitenteCnpj: null, emitenteNome: null,
      valorCents: null, situacao: 'cancelada', motivo: null, origem: p.origem, xmlPath: null,
      alertaDispensado: true, canceladaEm: em,
    })
    if (!nova) return cancelar(p, chave, em) // outra importação criou a nota antes: trata como conhecida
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

  const restaurante = await store.restaurante(restaurantId)
  if (!restaurante) throw new Error('restaurante não existe')
  const campos = {
    numero: nota.numero, serie: nota.serie, emitidaEm: nota.emitidaEm, emitenteCnpj: nota.emitenteCnpj,
    emitenteNome: nota.emitenteNome, valorCents: nota.valorCents, origem: p.origem,
  }
  const xmlPath = `${restaurantId}/nfe/${nota.chave}.xml`

  // Recusada é reavaliada: o CNPJ do restaurante pode ter sido cadastrado depois.
  if (!restaurante.cnpj || nota.destCnpj !== restaurante.cnpj) {
    if (existente?.situacao === 'recusada') return { status: 'recusada_cnpj' }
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

  // A nota fica 'resumo' até todas as parcelas terem sido tentadas: se algo cair no meio, reenviar completa o que faltou.
  let linha = existente
  if (!linha) {
    await store.inserirNota({
      restaurantId, chave: nota.chave, ...campos, situacao: 'resumo', motivo: null,
      xmlPath: null, alertaDispensado: false, canceladaEm: null,
    })
    // Importação concorrente criou a linha antes: segue como nota existente.
    linha = await store.notaPorChave(restaurantId, nota.chave)
    if (!linha) throw new Error('nota não encontrada')
  }
  const nfeId = linha.id

  if (!(await store.reivindicar(nfeId, (p.agora ?? (() => new Date()))()))) return { status: 'ja_existia' }
  try {
    // Quem reivindicou relê: a outra importação pode ter terminado entre a leitura e a reserva.
    const atual = await store.notaPorChave(restaurantId, nota.chave)
    if (!atual || atual.situacao === 'lancada' || atual.situacao === 'cancelada') return { status: 'ja_existia' }

    await store.salvarXml(xmlPath, p.xml)
    await store.atualizarNota(nfeId, { ...campos, situacao: 'resumo', motivo: null, xmlPath })
    await store.gravarItens(nfeId, nota.itens)
    if (nota.itens.length > 0) {
      // Preço de insumo é secundário ao lançamento: falhar aqui não derruba a importação (só ids no log).
      try {
        await store.precosDosInsumos(nfeId)
      } catch {
        p.log('nfe_precos_falhou', { restaurantId, chave: nota.chave, nfeId })
      }
    }

    const { contas, aliases, historico } = await store.classificacao(restaurantId)
    // Primeiro o que o restaurante já ensinou (apelido/histórico do fornecedor); depois o conteúdo da nota (NCM).
    const accountId = sugerirContaBot({
      fornecedor: nota.emitenteNome, descricao: `NF ${nota.numero} — ${nota.emitenteNome}`, kind: 'saida', aliases, historico, contas,
    }) ?? contaPelosItens(nota.itens, contas)
    const ligadas = await store.parcelasLigadas(nfeId)
    const jaLigadas = new Set(ligadas.map((l) => l.parcela))
    const ignorar = ligadas.map((l) => l.entryId)
    const criados: string[] = []
    let mesFechado = false
    let semValor = false
    for (const parcela of parcelasDaNota(nota)) {
      if (jaLigadas.has(parcela.parcela)) continue
      // Lançamento precisa de valor > 0 (o banco recusa): parcela zerada fica só anotada na nota.
      if (parcela.amountCents <= 0) {
        semValor = true
        continue
      }
      const duplicateOf = await store.findDuplicate({
        restaurantId, kind: 'saida', amountCents: parcela.amountCents, data: parcela.competenceOn, ignorar,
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
        p.log('nfe_insert_falhou', { restaurantId, chave: nota.chave, parcela: parcela.parcela, codigo: 'insert_falhou' })
        if (codigoDeDado(r.detalhe)) throw new ErroDocumento(r.detalhe as string)
        throw new Error('insert falhou')
      }
      criados.push(r.id)
      ignorar.push(r.id)
      await store.ligarLancamento(nfeId, r.id, parcela.parcela, duplicateOf)
    }

    // Um cancelamento pode ter chegado enquanto as parcelas eram lançadas: ele não viu os lançamentos novos.
    const depois = await store.notaPorChave(restaurantId, nota.chave)
    if (depois?.situacao === 'cancelada') {
      await store.descartarAConferir(nfeId)
      p.log('nfe_cancelada_durante', { restaurantId, chave: nota.chave, nfeId })
      return { status: 'cancelamento' }
    }

    const motivo = [mesFechado && MOTIVO_MES_FECHADO, semValor && MOTIVO_SEM_VALOR].filter(Boolean).join(' ') || null
    await store.atualizarNota(nfeId, { situacao: 'lancada', motivo })
    p.log('nfe_lancada', { restaurantId, chave: nota.chave, nfeId, parcelas: criados.length })
    if (mesFechado && criados.length + ligadas.length === 0) return { status: 'mes_fechado' }
    return { status: 'lancada', parcelas: criados.length, nfeId }
  } finally {
    await store.liberar(nfeId)
  }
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
    case 'mes_fechado':
      return 'Mês fechado'
  }
}
