// Recomenda a conta do lançamento da NF-e pelo conteúdo da nota: o NCM de cada item aponta uma folha do
// plano de contas (pelo nome), e vence a folha com mais valor na nota. Usado depois do fornecedor
// (apelido/histórico), então serve sobretudo ao fornecedor novo. Quem confere pode trocar a conta.
import { type ContaBot, normalizar } from '../finbot/conta.ts'

/** Prefixo do NCM → nome da folha. O prefixo mais longo vence (ex.: 0409 mel antes de 04 laticínios). */
const POR_NCM: [string, string][] = [
  // Bebidas
  ['2203', 'Alcoólicas'], ['2204', 'Alcoólicas'], ['2205', 'Alcoólicas'], ['2206', 'Alcoólicas'], ['2208', 'Alcoólicas'],
  ['220190', 'Gelo'],
  ['2201', 'Não alcoólicas'], ['2202', 'Não alcoólicas'], ['2009', 'Não alcoólicas'],
  // Comida
  ['02', 'Carnes e frango'], ['1601', 'Carnes e frango'], ['1602', 'Carnes e frango'],
  ['03', 'Peixes e frutos do mar'], ['1604', 'Peixes e frutos do mar'], ['1605', 'Peixes e frutos do mar'],
  ['07', 'Hortifruti cozinha'], ['08', 'Hortifruti cozinha'],
  ['04', 'Estoque refrigerado'], ['0409', 'Estoque seco'],
  ['09', 'Estoque seco'], ['10', 'Estoque seco'], ['11', 'Estoque seco'], ['12', 'Estoque seco'], ['15', 'Estoque seco'],
  ['17', 'Estoque seco'], ['18', 'Estoque seco'], ['19', 'Estoque seco'], ['20', 'Estoque seco'], ['21', 'Estoque seco'],
  ['2501', 'Estoque seco'],
  // Operação
  ['3401', 'Limpeza'], ['3402', 'Limpeza'], ['3808', 'Limpeza'],
  ['4818', 'Descartáveis gerais'],
  ['3923', 'Embalagens'], ['4819', 'Embalagens'], ['7607', 'Embalagens'],
  ['61', 'Uniformes'], ['62', 'Uniformes'], ['64', 'Uniformes'], ['65', 'Uniformes'],
]

function folhaDoNcm(ncm: string): string | null {
  let melhor: [string, string] | null = null
  for (const par of POR_NCM) {
    if (ncm.startsWith(par[0]) && (!melhor || par[0].length > melhor[0].length)) melhor = par
  }
  return melhor ? melhor[1] : null
}

export function contaPelosItens(itens: { ncm: string; valorCents: number }[], contas: ContaBot[]): string | null {
  // Só folhas que o lançamento de compra pode usar: ativa, não de sócio, não de receita.
  const porNome = new Map<string, string>()
  for (const c of contas) {
    if (c.level !== 'folha' || !c.active || c.partner || c.dreGroup === 'receita' || !c.nome) continue
    const chave = normalizar(c.nome)
    if (!porNome.has(chave)) porNome.set(chave, c.id)
  }

  const soma = new Map<string, number>()
  for (const i of itens) {
    const nome = folhaDoNcm(i.ncm.replace(/\D/g, ''))
    const id = nome && porNome.get(normalizar(nome))
    if (!id) continue
    soma.set(id, (soma.get(id) ?? 0) + Math.max(0, i.valorCents))
  }

  let melhor: string | null = null
  let maior = -1
  for (const [id, v] of soma) {
    if (v > maior) {
      melhor = id
      maior = v
    }
  }
  return melhor
}
