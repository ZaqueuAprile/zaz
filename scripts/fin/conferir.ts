// Conferência: o DRE que o Hub calcula com o que foi (ou será) gravado, contra o DRE da planilha.
// Mostra só as diferenças, por linha-folha ligada a uma folha, mais a receita bruta.
import type { Conta, ResultadoDre } from '../../aprile/app/src/fin/dre.ts'
import { ehAlvoDeVendas, ehFolhaDeVendas, folhasDoPlano, type Ligacao } from './ligacao.ts'
import type { MesDre } from './tipos.ts'

export interface Diferenca {
  month: string
  linha: string
  planilha: number
  hub: number
  diferenca: number
}

export const LINHA_RECEITA_BRUTA = 'Receita bruta'

export function conferir(
  dreHub: Map<string, ResultadoDre>,
  dreSheet: MesDre[],
  ligacao: Ligacao,
  extra: { contas: Conta[]; porFolha: Map<string, Map<string, number>> },
): Diferenca[] {
  const folhas = folhasDoPlano(extra.contas)
  const vendas = new Set(folhas.filter(ehFolhaDeVendas).map((f) => f.name))
  const folhaDoRotulo = new Map<string, string>()
  for (const l of ligacao.dreLinhas) if (l.folha) folhaDoRotulo.set(l.rotulo, l.folha)
  const folhasDaPlanilha = new Set(folhaDoRotulo.values())

  const out: Diferenca[] = []
  for (const mes of [...dreSheet].sort((a, b) => a.month.localeCompare(b.month))) {
    if (mes.linhas.length === 0) continue
    const planilha = new Map<string, number>()
    for (const l of mes.linhas) {
      const f = folhaDoRotulo.get(l.rotulo)
      if (f) planilha.set(f, (planilha.get(f) ?? 0) + l.cents)
    }
    const hubFolhas = extra.porFolha.get(mes.month) ?? new Map<string, number>()
    const linhas: Diferenca[] = []

    let planilhaReceita = 0
    let temReceita = false
    for (const [f, c] of planilha) {
      if (vendas.has(f) || ehAlvoDeVendas(f)) {
        planilhaReceita += c
        temReceita = true
      }
    }
    if (temReceita) {
      const hub = dreHub.get(mes.month)?.receitaBruta ?? 0
      if (hub !== planilhaReceita) linhas.push({ month: mes.month, linha: LINHA_RECEITA_BRUTA, planilha: planilhaReceita, hub, diferenca: hub - planilhaReceita })
    }
    for (const f of [...folhasDaPlanilha].filter((x) => !vendas.has(x) && !ehAlvoDeVendas(x)).sort((a, b) => a.localeCompare(b))) {
      const p = planilha.get(f) ?? 0
      const h = hubFolhas.get(f) ?? 0
      if (p !== h) linhas.push({ month: mes.month, linha: f, planilha: p, hub: h, diferenca: h - p })
    }
    out.push(...linhas)
  }
  return out
}
