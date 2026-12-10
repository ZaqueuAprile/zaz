// Tabela dos itens de uma nota fiscal de compra: o que veio, quanto e por quanto.
import type { ItemNota } from '../../fin/apiNfe'
import { formatBRL } from '../../fin/money'

const qtd = (q: number | string | null) => (q == null ? '—' : Number(q).toLocaleString('pt-BR', { maximumFractionDigits: 4 }))
const brl = (c: number | string | null | undefined) => (c == null ? '—' : formatBRL(Number(c)))

export default function ItensNota({ itens, totalNota }: { itens: ItemNota[]; totalNota?: number | null }) {
  const soma = itens.reduce((s, i) => s + Number(i.valor_cents ?? 0), 0)
  return (
    <div className="tabela-rolagem">
      <table className="livro-tabela itens-nota">
        <thead>
          <tr><th>Item</th><th className="num">Qtd</th><th>Un</th><th className="num">Valor unit.</th><th className="num">Total</th></tr>
        </thead>
        <tbody>
          {itens.map((i) => (
            <tr key={i.id}>
              <td>{i.descricao ?? '—'}{i.codigo && <div className="muted">cód. {i.codigo}</div>}</td>
              <td className="num">{qtd(i.quantidade)}</td>
              <td>{i.unidade ?? ''}</td>
              <td className="num">{brl(i.valor_unit_cents)}</td>
              <td className="num">{brl(i.valor_cents)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={4}>{`${itens.length} ${itens.length === 1 ? 'item' : 'itens'}`}</td><td className="num">{formatBRL(soma)}</td></tr>
          {totalNota != null && Number(totalNota) !== soma && (
            <tr><td colSpan={4} className="muted">Total da nota (com frete, impostos e descontos)</td><td className="num">{formatBRL(Number(totalNota))}</td></tr>
          )}
        </tfoot>
      </table>
    </div>
  )
}
