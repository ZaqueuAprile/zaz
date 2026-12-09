// Gráfico de barras em SVG, uma barra por item; o valor aparece ao passar o mouse (title).
export default function Barras({ dados, altura = 160 }: { dados: { rotulo: string; valor: number }[]; altura?: number }) {
  const n = Math.max(dados.length, 1)
  const larg = 10 * n
  const topo = 4
  const base = altura - 18
  const max = Math.max(1, ...dados.map((d) => d.valor))
  return (
    <svg className="barras" viewBox={`0 0 ${larg} ${altura}`} width="100%" role="img" aria-label="Faturamento por dia" preserveAspectRatio="none">
      {dados.map((d, i) => {
        const h = d.valor > 0 ? Math.max(0.5, ((base - topo) * d.valor) / max) : 0
        return (
          <g key={`${d.rotulo}-${i}`}>
            <rect x={i * 10 + 1.5} y={base - h} width={7} height={h} rx={1} fill="var(--gold)">
              <title>{`${d.rotulo}: ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(d.valor / 100)}`}</title>
            </rect>
            {(i === 0 || (i + 1) % 5 === 0) && (
              <text x={i * 10 + 5} y={altura - 5} textAnchor="middle" fontSize={5} fill="var(--muted)">{d.rotulo}</text>
            )}
          </g>
        )
      })}
      <line x1={0} x2={larg} y1={base} y2={base} stroke="var(--line)" strokeWidth={0.5} />
    </svg>
  )
}
