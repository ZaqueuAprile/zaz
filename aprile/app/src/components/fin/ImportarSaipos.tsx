// "Importar do Saipos" na tela Vendas: lê os .xlsx no navegador, mostra a prévia e grava arquivo por arquivo
// (período → pagamentos → itens). Cada arquivo grava tudo ou nada; se um falha, os anteriores ficam gravados
// e "Gravar" de novo só tenta os que faltam.
import { useRef, useState } from 'react'
import { cardapio } from '../../fin/api'
import {
  dataBR, diasDigitadas, emLista, importarItens, importarPagamentos, importarPeriodo, mensagemSaipos, MSG_FALHA_GRAVAR,
  MSG_FALHA_PREVIA, MSG_FORMATO_DESCONHECIDO, MSG_MES_FECHADO_SAIPOS, MSG_PERIODO_EM_CONFLITO, MSG_PRATOS_NAO_CARREGARAM,
  nomeMes, previaSaipos, type EscolhaPrato, type PreviaSaipos,
} from '../../fin/apiSaipos'
import { formatBRL } from '../../fin/money'
import {
  ErroSaipos, lerArquivo, type Leitura, type LeituraItens, type LeituraPagamentos, type LeituraPeriodo,
} from '../../fin/saipos/ler'

const FORMAS: [string, string][] = [
  ['credito', 'Crédito'], ['debito', 'Débito'], ['pix', 'Pix'], ['fiado', 'Fiado'], ['dinheiro', 'Dinheiro'], ['externa', 'Vendas externas'],
]
const ORIGENS: Record<string, string> = { salao: 'Salão', delivery: 'Delivery' }
const TIPOS: Record<Leitura['tipo'], string> = {
  periodo: 'Vendas por período', pagamentos: 'Vendas por forma de pagamento', itens: 'Itens vendidos',
}

interface Selecao {
  periodo?: LeituraPeriodo
  pagamentos?: LeituraPagamentos
  itens?: LeituraItens
  previa: PreviaSaipos
  /** Pratos ativos do restaurante, para "É o prato…". */
  pratos: { id: string; name: string }[]
  /** O cardápio não carregou: só dá para criar pratos novos. */
  pratosFalhou: boolean
}

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`
/** 'aaaa-mm-dd' a 'aaaa-mm-dd' → '02/12 a 07/12/2026'. */
const periodo = (ini: string, fim: string) =>
  ini === fim ? dataBR(ini) : `${ini.slice(0, 4) === fim.slice(0, 4) ? dataBR(ini).slice(0, 5) : dataBR(ini)} a ${dataBR(fim)}`

function somar<T>(xs: T[], chave: (x: T) => string, valor: (x: T) => number): Map<string, number> {
  const m = new Map<string, number>()
  for (const x of xs) m.set(chave(x), (m.get(chave(x)) ?? 0) + valor(x))
  return m
}

export default function ImportarSaipos({ rid, nomeRestaurante, onImportado }: {
  rid: string; nomeRestaurante: string; onImportado: () => void
}) {
  const [lendo, setLendo] = useState(false)
  const [erros, setErros] = useState<string[]>([])
  const [sel, setSel] = useState<Selecao | null>(null)
  const [substituir, setSubstituir] = useState(false)
  const [escolhas, setEscolhas] = useState<Record<string, string>>({})
  const [gravando, setGravando] = useState(false)
  const [gravados, setGravados] = useState<string[]>([])
  const [falha, setFalha] = useState('')
  const [ok, setOk] = useState('')
  const vez = useRef(0)
  const entrada = useRef<HTMLInputElement>(null)

  function limpar() {
    setErros([]); setSel(null); setSubstituir(false); setEscolhas({}); setGravados([]); setFalha(''); setOk('')
  }

  async function escolher(files: FileList | null) {
    const lista = Array.from(files ?? [])
    if (!lista.length) return
    const minha = ++vez.current
    limpar()
    setLendo(true)
    try {
      const leituras: Leitura[] = []
      const errosLeitura: string[] = []
      for (const f of lista) {
        try {
          leituras.push(await lerArquivo(await f.arrayBuffer(), f.name))
        } catch (e) {
          errosLeitura.push(e instanceof ErroSaipos ? mensagemSaipos(e) : MSG_FORMATO_DESCONHECIDO(f.name))
        }
      }
      for (const tipo of Object.keys(TIPOS) as Leitura['tipo'][]) {
        const doTipo = leituras.filter((l) => l.tipo === tipo)
        if (doTipo.length > 1) {
          errosLeitura.push(`Escolha um arquivo de cada tipo: ${emLista(doTipo.map((l) => l.arquivo))} são de ${TIPOS[tipo]}.`)
        }
      }
      if (minha !== vez.current) return
      if (errosLeitura.length) return setErros(errosLeitura)

      const itens = leituras.find((l): l is LeituraItens => l.tipo === 'itens')
      const [r, pratos] = await Promise.all([
        previaSaipos(rid, leituras),
        itens ? cardapio(rid) : Promise.resolve({ data: [], error: null }),
      ])
      if (minha !== vez.current) return
      if (r.error || !r.data) {
        // Permissão e formato têm mensagem própria; qualquer outra falha da prévia pede nova tentativa.
        const m = mensagemSaipos(r.error)
        return setErros([m === MSG_FALHA_GRAVAR ? MSG_FALHA_PREVIA : m])
      }
      setSel({
        periodo: leituras.find((l): l is LeituraPeriodo => l.tipo === 'periodo'),
        pagamentos: leituras.find((l): l is LeituraPagamentos => l.tipo === 'pagamentos'),
        itens,
        previa: r.data,
        pratos: ((pratos.data as { id: string; name: string; active: boolean }[] | null) ?? []).filter((p) => p.active),
        pratosFalhou: !!pratos.error,
      })
    } finally {
      if (minha === vez.current) setLendo(false)
    }
  }

  async function gravar() {
    if (!sel) return
    setGravando(true)
    setFalha('')
    // Nova tentativa depois de falha parcial: os arquivos já gravados não são regravados.
    const feitos: string[] = [...gravados]
    const antes = feitos.length
    const pendente = <T extends Leitura>(l?: T): l is T => !!l && !feitos.includes(l.arquivo)
    const partes: string[] = []
    let diasPeriodo: number | null = null // gravado nesta vez
    const falhou = (arquivo: string, error: Parameters<typeof mensagemSaipos>[0]) => {
      setFalha(`Não entrou: ${arquivo} — ${mensagemSaipos(error)}`)
      // Vendas digitadas que a prévia não viu: mostra a caixa "Substituir as vendas digitadas destes dias".
      const dias = diasDigitadas(error)
      if (dias.length) {
        setSel((s) => s && {
          ...s, previa: { ...s.previa, digitadas: [...new Set([...s.previa.digitadas, ...dias])].sort() },
        })
      }
    }
    try {
      if (pendente(sel.periodo)) {
        const r = await importarPeriodo(rid, sel.periodo)
        if (r.error) return falhou(sel.periodo.arquivo, r.error)
        feitos.push(sel.periodo.arquivo)
        diasPeriodo = r.data?.dias ?? 0
      }
      if (pendente(sel.pagamentos)) {
        const r = await importarPagamentos(rid, sel.pagamentos, substituir)
        if (r.error) return falhou(sel.pagamentos.arquivo, r.error)
        feitos.push(sel.pagamentos.arquivo)
        // "dias" da função: dias distintos do arquivo com venda (o leitor não manda célula zero).
        partes.push(plural(r.data?.dias ?? 0, 'dia de vendas', 'dias de vendas'))
      } else if (diasPeriodo !== null) {
        partes.push(plural(diasPeriodo, 'dia de pedidos', 'dias de pedidos'))
      }
      if (pendente(sel.itens)) {
        const casados = new Map(sel.previa.pratos.map((p) => [p.nome, p.prato_id]))
        const e: Record<string, EscolhaPrato> = {}
        for (const it of sel.itens.itens) {
          const id = casados.get(it.nome) ?? (escolhas[it.nome] && escolhas[it.nome] !== 'criar' ? escolhas[it.nome] : null)
          e[it.nome] = id ? { pratoId: id } : { criar: true }
        }
        const r = await importarItens(rid, sel.itens, e)
        if (r.error) return falhou(sel.itens.arquivo, r.error)
        feitos.push(sel.itens.arquivo)
        partes.push(plural(r.data?.pratos ?? 0, 'prato', 'pratos'))
      }
      limpar()
      setOk(`Importado: ${partes.join(', ')}`)
    } finally {
      setGravados(feitos)
      setGravando(false)
      if (feitos.length > antes) onImportado()
    }
  }

  const previa = sel?.previa
  const novos = sel?.itens && previa ? previa.pratos.filter((p) => !p.prato_id) : []
  const precisaCaixa = !!previa && !!sel?.pagamentos && previa.digitadas.length > 0
  const bloqueado = !previa || previa.meses_fechados.length > 0 || (!!sel?.itens && previa.conflitos_itens.length > 0)

  const avisos: string[] = []
  if (sel && previa) {
    for (const f of sel.pagamentos?.formasDesconhecidas ?? []) avisos.push(`Forma '${f}' gravada como Vendas externas`)
    for (const o of sel.periodo?.origensDesconhecidas ?? []) avisos.push(`Origem '${o}' contada como Salão`)
    if (sel.itens?.quantidadesArredondadas.length) avisos.push(`Quantidade arredondada: ${sel.itens.quantidadesArredondadas.join(', ')}`)
    for (const s of previa.servico_outros) {
      avisos.push(`Já há ${formatBRL(Number(s.cents))} em Serviço 10% em ${nomeMes(s.mes)}; pode duplicar a dedução`)
    }
    for (const t of previa.taxa_paga) {
      avisos.push(`A taxa de ${nomeMes(t.mes)} já foi marcada como paga (${formatBRL(Number(t.cents))}); o valor será recalculado`)
    }
    if (sel.itens && sel.pratosFalhou) avisos.push(MSG_PRATOS_NAO_CARREGARAM)
    if (sel.pagamentos && !sel.periodo) avisos.push('Sem arquivo de período: taxa e pedidos não mudam')
    if (sel.periodo && !sel.pagamentos) avisos.push('Para repartir as vendas por origem, importe junto o arquivo de pagamentos')
  }

  return (
    <section className="saipos">
      <div className="acoes">
        <button type="button" className="btn-line" disabled={lendo || gravando} onClick={() => entrada.current?.click()}>
          {lendo ? 'Lendo...' : 'Importar do Saipos'}
        </button>
        <input ref={entrada} type="file" accept=".xlsx" multiple hidden aria-label="Importar do Saipos"
          onChange={(e) => { void escolher(e.target.files); e.target.value = '' }} />
      </div>

      {erros.map((e) => <p key={e} className="erro" role="alert">{e}</p>)}
      {ok && <p className="ok" role="status">{ok}</p>}

      {sel && previa && (
        <div className="saipos-previa">
          <p>Prévia — grava em: <strong>{nomeRestaurante}</strong></p>

          {sel.periodo && (() => {
            const l = sel.periodo
            const porOrigem = somar(l.dias, (d) => d.channel, (d) => d.total_cents)
            const taxaMes = somar(l.dias, (d) => `${d.dia.slice(0, 7)}-01`, (d) => d.taxa_cents)
            return (
              <div aria-label={TIPOS.periodo} role="group">
                <p><strong>{TIPOS.periodo}</strong> {periodo(l.inicio, l.fim)} — {plural(l.pedidos, 'pedido', 'pedidos')} ({plural(l.cancelados, 'cancelado fora', 'cancelados fora')})</p>
                <p className="muted">
                  {[...porOrigem].map(([c, v]) => `${ORIGENS[c] ?? c} ${formatBRL(v)}`).join(' · ')}
                  {' · '}Taxa de serviço (Serviço 10%, a pagar): {[...taxaMes].map(([m, v]) => `${nomeMes(m)} ${formatBRL(v)}`).join(' · ')}
                </p>
              </div>
            )
          })()}

          {sel.pagamentos && (() => {
            const l = sel.pagamentos
            const porForma = somar(l.vendas, (v) => v.forma, (v) => v.cents)
            const total = l.vendas.reduce((s, v) => s + v.cents, 0)
            return (
              <div aria-label={TIPOS.pagamentos} role="group">
                <p><strong>{TIPOS.pagamentos}</strong> {periodo(l.inicio, l.fim)}</p>
                <p className="muted">
                  {FORMAS.filter(([f]) => porForma.has(f)).map(([f, t]) => `${t} ${formatBRL(porForma.get(f)!)}`).join(' · ')}
                  {'  '}<strong>Total {formatBRL(total)}</strong>
                </p>
                {previa.digitadas.length > 0 && (
                  <>
                    <p className="aviso">⚠ {emLista(previa.digitadas.map(dataBR))} {previa.digitadas.length === 1 ? 'tem' : 'têm'} vendas digitadas</p>
                    <label className="saipos-caixa">
                      <input type="checkbox" checked={substituir} onChange={(e) => setSubstituir(e.target.checked)} />
                      Substituir as vendas digitadas destes dias
                    </label>
                  </>
                )}
              </div>
            )
          })()}

          {sel.itens && (
            <div aria-label={TIPOS.itens} role="group">
              <p><strong>{TIPOS.itens}</strong> {periodo(sel.itens.inicio, sel.itens.fim)} — {plural(sel.itens.itens.length, 'prato', 'pratos')}, {plural(novos.length, 'novo', 'novos')}</p>
              {novos.length > 0 && (
                <ul className="saipos-novos">
                  {novos.map((p) => (
                    <li key={p.nome}>
                      <span>{p.nome} →</span>
                      <select aria-label={p.nome} value={escolhas[p.nome] ?? 'criar'} onChange={(e) => setEscolhas({ ...escolhas, [p.nome]: e.target.value })}>
                        <option value="criar">Criar prato</option>
                        {sel.pratos.map((m) => <option key={m.id} value={m.id}>{`É o prato ${m.name}`}</option>)}
                      </select>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {previa.meses_fechados.length > 0 && <p className="erro" role="alert">{MSG_MES_FECHADO_SAIPOS(previa.meses_fechados)}</p>}
          {sel.itens && previa.conflitos_itens.length > 0 && <p className="erro" role="alert">{MSG_PERIODO_EM_CONFLITO(previa.conflitos_itens)}</p>}

          {avisos.length > 0 && (
            <ul className="saipos-avisos" aria-label="Avisos">
              {avisos.map((a) => <li key={a} className="aviso">⚠ {a}</li>)}
            </ul>
          )}

          {gravados.map((g) => <p key={g} className="ok">{`Gravado: ${g}`}</p>)}
          {falha && <p className="erro" role="alert">{falha}</p>}

          <div className="acoes">
            <button type="button" className="btn" disabled={gravando || bloqueado || (precisaCaixa && !substituir)} onClick={() => void gravar()}>
              {gravando ? 'Gravando...' : 'Gravar'}
            </button>
            <button type="button" className="btn-line" disabled={gravando} onClick={limpar}>Cancelar</button>
          </div>
        </div>
      )}
    </section>
  )
}
