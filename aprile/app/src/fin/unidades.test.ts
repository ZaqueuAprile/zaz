import { describe, expect, it } from 'vitest'
import { custoUnitarioBase, normalizar, precoPorFator, sugerirInsumo, sugerirLigacao, sugerirRevenda, textoConta, unidadeBase } from './unidades'

describe('unidades', () => {
  it('unidade base de cada insumo', () => {
    expect(unidadeBase('kg')).toBe('g')
    expect(unidadeBase('L')).toBe('mL')
    expect(unidadeBase('un')).toBe('un')
  })
  it('custo por unidade base', () => {
    expect(custoUnitarioBase(4000, 'kg')).toBe(4)
    expect(custoUnitarioBase(900, 'L')).toBe(0.9)
    expect(custoUnitarioBase(450, 'un')).toBe(450)
  })
  it('preço por fator arredonda', () => {
    expect(precoPorFator(5400, 12)).toBe(450)
    expect(precoPorFator(1000, 3)).toBe(333)
    expect(precoPorFator(1001, 2)).toBe(501)
  })
  it('texto da conta', () => {
    expect(textoConta('CX', 12, 'un', 5400)).toBe('1 CX = 12 un → R$ 4,50 por un')
    expect(textoConta('SC', 25, 'kg', 10000)).toBe('1 SC = 25 kg → R$ 4,00 por kg')
  })
  it('texto da conta usa vírgula decimal', () => {
    expect(textoConta('KG', 0.5, 'kg', 1000)).toBe('1 KG = 0,5 kg → R$ 20,00 por kg')
  })
  it('normaliza e sugere por palavras em comum', () => {
    expect(normalizar('  Açúcar-Refinado 1KG ')).toBe('acucar refinado 1kg')
    const l = [{ id: '1', nome: 'Farinha de trigo' }, { id: '2', nome: 'Açúcar' }, { id: '3', nome: 'Queijo muçarela' }]
    expect(sugerirInsumo('ACUCAR REFINADO UNIAO 1KG', l)?.id).toBe('2')
    expect(sugerirInsumo('FARINHA TRIGO TIPO 1', l)?.id).toBe('1')
    expect(sugerirInsumo('Molho de tomate', l)).toBeNull()
    expect(sugerirInsumo('Orégano', l)).toBeNull()
  })
})

describe('sugerirLigacao', () => {
  const item = (descricao: string, unidade: string, ncm = '07020000') => ({ descricao, unidade, ncm })
  const AZEITE = { id: 'az', nome: 'Azeite', unidade: 'L' as const }
  const TOMATE = { id: 'tom', nome: 'Tomate', unidade: 'kg' as const }

  it('unidade de medida na nota: KG, G, L e ML viram kg/L com o fator certo', () => {
    expect(sugerirLigacao(item('TOMATE B7', 'KG'), [])).toMatchObject({ acao: 'ligar', unidade: 'kg', fator: 1, segura: true })
    expect(sugerirLigacao(item('QUEIJO', 'G'), [])).toMatchObject({ unidade: 'kg', fator: 0.001, segura: true })
    expect(sugerirLigacao(item('LEITE', 'LT'), [])).toMatchObject({ unidade: 'L', fator: 1, segura: true })
    expect(sugerirLigacao(item('XAROPE', 'ML'), [])).toMatchObject({ unidade: 'L', fator: 0.001, segura: true })
  })

  it('embalagem na unidade da nota: o tamanho vem da descrição', () => {
    expect(sugerirLigacao(item('AZEITE OLIVA EXT VIRG 5,05L LA PASTINA', 'UN', '15092000'), [])).toMatchObject({ unidade: 'L', fator: 5.05, segura: true })
    expect(sugerirLigacao(item('ALCAPARRAS MEDIA BD 1,8KG CHEF&CO', 'BD', '20019000'), [])).toMatchObject({ unidade: 'kg', fator: 1.8, segura: true })
    expect(sugerirLigacao(item('CAFE TRAD VACUO 250G PILAO', 'PT', '09012100'), [])).toMatchObject({ unidade: 'kg', fator: 0.25, segura: true })
    expect(sugerirLigacao(item('Miolo Selecao Branco 750ml', 'GF', '22042100'), [])).toMatchObject({ unidade: 'L', fator: 0.75, segura: true })
    expect(sugerirLigacao(item('CREME DE LEITE 15% 1,03KG ITALAC', 'CX', '04015021'), [])).toMatchObject({ unidade: 'kg', fator: 1.03, segura: true })
  })

  it('pacote com várias unidades: 12X350ML = 4,2 L', () => {
    expect(sugerirLigacao(item('REFRIG COLA 12X350ML', 'FD', '22021000'), [])).toMatchObject({ unidade: 'L', fator: 4.2, segura: true })
  })

  it('UN sem tamanho é 1 un; DZ é 12 un', () => {
    expect(sugerirLigacao(item('LIMAO', 'UN', '08055000'), [])).toMatchObject({ unidade: 'un', fator: 1, segura: true })
    expect(sugerirLigacao(item('OVOS DE GALINHA', 'DZ', '04072100'), [])).toMatchObject({ unidade: 'un', fator: 12, segura: true })
  })

  it('caixa/pacote sem tamanho na descrição: unidade un, fator em branco para quem confere, não é segura', () => {
    expect(sugerirLigacao(item('OVOS DE GALINHA', 'CT', '04072100'), [])).toMatchObject({ unidade: 'un', fator: null, segura: false })
  })

  it('o que não é comida nem bebida (pelo NCM) é sugerido para ignorar', () => {
    expect(sugerirLigacao(item('CALCA SARUEL VERDE', 'UN', '61099000'), [])).toMatchObject({ acao: 'ignorar', segura: true })
    expect(sugerirLigacao(item('DETERGENTE 5L', 'UN', '34022000'), [])).toMatchObject({ acao: 'ignorar', segura: true })
  })

  it('sem NCM: sugere a ligação, mas não é segura', () => {
    expect(sugerirLigacao({ descricao: 'TOMATE', unidade: 'KG', ncm: null }, [])).toMatchObject({ acao: 'ligar', segura: false })
  })

  it('usa o insumo que já existe com o mesmo nome e a mesma unidade', () => {
    expect(sugerirLigacao(item('AZEITE OLIVA EXT VIRG 5,05L LA PASTINA', 'UN', '15092000'), [AZEITE, TOMATE]).insumoId).toBe('az')
    expect(sugerirLigacao(item('TOMATE B7', 'KG'), [AZEITE, TOMATE]).insumoId).toBe('tom')
  })

  it('insumo parecido mas de outra unidade não serve: sugere criar', () => {
    const s = sugerirLigacao(item('TOMATE PELADO 2,5KG', 'LT'), [{ id: 't', nome: 'Tomate', unidade: 'un' }])
    expect(s.insumoId).toBeNull()
  })

  it('nome do insumo novo é a descrição com só a primeira letra maiúscula, mantendo o tamanho (garrafas diferentes não se confundem)', () => {
    expect(sugerirLigacao(item('AZEITE OLIVA EXT VIRG 5,05L LA PASTINA', 'UN', '15092000'), []).nomeNovo).toBe('Azeite oliva ext virg 5,05l la pastina')
    expect(sugerirLigacao(item('CERVEJA HEINEKEN 600ML', 'UN', '22030000'), []).nomeNovo).toBe('Cerveja heineken 600ml')
    expect(sugerirLigacao(item('CERVEJA HEINEKEN LN 330ML', 'UN', '22030000'), []).nomeNovo).toBe('Cerveja heineken ln 330ml')
  })
})

describe('sugerirRevenda', () => {
  const ins = (id: string, nome: string, unidade: 'kg' | 'L' | 'un', ativo = true) => ({ id, nome, unidade, ativo })
  const INSUMOS = [
    ins('h600', 'Cerveja heineken 600ml', 'L'),
    ins('hln', 'Cerveja heineken ln 330ml', 'L'),
    ins('cgas', 'Agua mineral com gas 500ml', 'un'),
    ins('sgas', 'Agua mineral sem gas 500ml', 'un'),
    ins('coz', 'Refrig coca cola zero lata', 'un'),
    ins('miolo', 'Miolo selecao branco 750ml', 'L'),
    ins('tom', 'Tomate b7', 'kg'),
  ]

  it('cerveja: casa pelo nome e pelo tamanho; insumo em L vira os mL da garrafa', () => {
    expect(sugerirRevenda('Heineken 600ml', INSUMOS)).toEqual({ insumoId: 'h600', insumoNome: 'Cerveja heineken 600ml', quantidade: 600, unidadeBase: 'mL' })
  })

  it('água com gás e sem gás não se confundem; insumo em un vira 1 un', () => {
    expect(sugerirRevenda('Água com gás', INSUMOS)).toMatchObject({ insumoId: 'cgas', quantidade: 1, unidadeBase: 'un' })
    expect(sugerirRevenda('Água sem gás', INSUMOS)).toMatchObject({ insumoId: 'sgas' })
  })

  it('garrafa de vinho: sem tamanho no cardápio, usa o tamanho do nome do insumo', () => {
    expect(sugerirRevenda('Miolo seleção branco', INSUMOS)).toMatchObject({ insumoId: 'miolo', quantidade: 750, unidadeBase: 'mL' })
  })

  it('toda palavra do cardápio precisa estar no insumo: "Coca cola normal" não vira a zero', () => {
    expect(sugerirRevenda('Coca cola zero', INSUMOS)).toMatchObject({ insumoId: 'coz' })
    expect(sugerirRevenda('Coca cola normal', INSUMOS)).toBeNull()
  })

  it('taça é dose, não garrafa: não sugere', () => {
    expect(sugerirRevenda('Miolo seleção branco TAÇA', INSUMOS)).toBeNull()
  })

  it('empate entre dois insumos não sugere', () => {
    expect(sugerirRevenda('Heineken', INSUMOS)).toBeNull()
  })

  it('ignora insumo inativo, em kg, ou em L sem tamanho conhecido', () => {
    expect(sugerirRevenda('Tomate', INSUMOS)).toBeNull()
    expect(sugerirRevenda('Heineken 600ml', [ins('h', 'Cerveja heineken 600ml', 'L', false)])).toBeNull()
    expect(sugerirRevenda('Suco laranja', [ins('s', 'Suco laranja', 'L')])).toBeNull()
  })
})
