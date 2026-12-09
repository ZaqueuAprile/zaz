// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '../lib/can'

const h = vi.hoisted(() => ({
  role: 'dona' as Role,
  rows: [] as Array<Record<string, unknown>>,
  invoke: vi.fn(),
  writeText: vi.fn(),
  buscas: 0,
}))

function builder(resultado: () => unknown) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(resultado()).then(res, rej)
  return b
}
const sbFalso = {
  from: (t: string) => builder(() => {
    if (t === 'restaurants') return { data: [{ code: 'K7M2QX' }], error: null }
    h.buscas++
    return { data: h.rows, error: null }
  }),
  functions: { invoke: (...a: unknown[]) => h.invoke(...a) },
}
vi.mock('../lib/supabase', () => ({ getSupabase: () => sbFalso }))
vi.mock('../lib/session-context', () => ({
  useSession: () => ({ user: { id: 'u-eu' }, current: { restaurantId: 'r1', role: h.role } }),
}))

import Equipe from './Equipe'

const M = (id: string, name: string, role: Role, extra: Record<string, unknown> = {}) => ({
  id, name, role, phone: null, email: null, active: true, user_id: `u-${id}`, ...extra,
})

beforeEach(() => {
  h.role = 'dona'
  h.buscas = 0
  h.rows = [
    M('eu', 'Eu Dona', 'dona', { user_id: 'u-eu', email: 'eu@x.com' }),
    M('g1', 'Gil Gerente', 'gerente', { email: 'gil@x.com' }),
    M('a1', 'Ana Atendente', 'atendente'),
    M('s1', 'Suporte Z', 'suporte', { email: 's@aprile.com' }),
    M('c9', 'Carlos Antigo', 'cozinha', { active: false }),
  ]
  h.invoke.mockResolvedValue({ data: { id: 'novo' }, error: null })
  Object.assign(navigator, { clipboard: { writeText: h.writeText } })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const abrirForm = async () => {
  await screen.findByText('Gil Gerente')
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar pessoa' }))
}
const opcoes = (el: HTMLElement) => within(el).getAllByRole('option').map((o) => o.textContent)
const erroDaFuncao = (code: string) => ({ data: null, error: { context: { json: async () => ({ error: code }) } } })

describe('Equipe', () => {
  it('mostra o código do restaurante e copia', async () => {
    render(<Equipe />)
    expect(await screen.findByText('K7M2QX')).toBeTruthy()
    expect(screen.getByText(/tablet|celular/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copiar' }))
    expect(h.writeText).toHaveBeenCalledWith('K7M2QX')
  })

  it('lista ativos com função e deixa desativados numa seção à parte', async () => {
    render(<Equipe />)
    await screen.findByText('Gil Gerente')
    expect(screen.getByText('Ana Atendente')).toBeTruthy()
    expect(screen.getByText('Suporte Aprile')).toBeTruthy()
    expect(screen.queryByText('Carlos Antigo')).toBeNull()
    fireEvent.click(screen.getByText(/Desativados \(1\)/))
    expect(screen.getByText('Carlos Antigo')).toBeTruthy()
  })

  it('gerente não vê Gerente/Dona/Suporte no seletor de função', async () => {
    h.role = 'gerente'
    render(<Equipe />)
    await abrirForm()
    expect(opcoes(screen.getByLabelText('Função'))).toEqual(['Atendente', 'Cozinha'])
  })

  it('dona não oferece Suporte Aprile; suporte oferece', async () => {
    render(<Equipe />)
    await abrirForm()
    expect(opcoes(screen.getByLabelText('Função'))).toEqual(['Dona', 'Gerente', 'Atendente', 'Cozinha'])
    cleanup()
    h.role = 'suporte'
    render(<Equipe />)
    await abrirForm()
    expect(opcoes(screen.getByLabelText('Função'))).toContain('Suporte Aprile')
  })

  it('gerente não vê ações em Dona/Gerente/Suporte, mas vê em Atendente', async () => {
    h.role = 'gerente'
    h.rows = [M('d', 'Dona D', 'dona'), M('eu', 'Eu Gerente', 'gerente', { user_id: 'u-eu' }), M('a1', 'Ana Atendente', 'atendente')]
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    expect(screen.getAllByRole('button', { name: /^Editar/ })).toHaveLength(1)
  })

  it('criar Atendente exige PIN de 6 dígitos', async () => {
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'atendente' } })
    expect(screen.queryByLabelText('E-mail')).toBeNull()
    fireEvent.change(screen.getByLabelText('PIN de 6 dígitos'), { target: { value: '12345' } })
    fireEvent.change(screen.getByLabelText('Repita o PIN'), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }))
    expect(screen.getByRole('alert').textContent).toContain('6 dígitos')
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('PIN diferente da confirmação não envia', async () => {
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'cozinha' } })
    fireEvent.change(screen.getByLabelText('PIN de 6 dígitos'), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('Repita o PIN'), { target: { value: '654321' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }))
    expect(screen.getByRole('alert').textContent).toContain('não conferem')
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('cria Atendente com PIN válido, confirma e recarrega', async () => {
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: ' Bia ' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'atendente' } })
    fireEvent.change(screen.getByLabelText('PIN de 6 dígitos'), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('Repita o PIN'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'create', restaurantId: 'r1', name: 'Bia', phone: null, role: 'atendente', pin: '123456' } }))
    expect((await screen.findByRole('status')).textContent).toContain('cadastrad')
  })

  it('criar função de e-mail envia o e-mail e não o PIN', async () => {
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Gabi' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'gerente' } })
    expect(screen.queryByLabelText('PIN de 6 dígitos')).toBeNull()
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'gabi@x.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'create', restaurantId: 'r1', name: 'Gabi', phone: null, role: 'gerente', email: 'gabi@x.com' } }))
  })

  it('already_member vira mensagem amigável', async () => {
    h.invoke.mockResolvedValue(erroDaFuncao('already_member'))
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Gabi' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'gerente' } })
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'gabi@x.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('já faz parte'))
  })

  it('desativar pede confirmação antes de chamar', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    expect(h.invoke).not.toHaveBeenCalled()
    expect(screen.getByText(/Desativar Ana Atendente\?/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sim, desativar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'update', memberId: 'a1', active: false } }))
  })

  it('cancelar a confirmação não chama', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('na própria linha não há troca de função nem desativar', async () => {
    render(<Equipe />)
    await screen.findByText('Eu Dona')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Eu Dona' }))
    expect(screen.queryByRole('button', { name: 'Desativar' })).toBeNull()
    expect(screen.queryByLabelText('Função de Eu Dona')).toBeNull()
    expect(screen.getByLabelText('Nome de Eu Dona')).toBeTruthy()
  })

  it('troca de função só dentro do mesmo tipo de login', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    expect(opcoes(screen.getByLabelText('Função de Ana Atendente'))).toEqual(['Atendente', 'Cozinha'])
  })

  it('novo PIN exige 6 dígitos iguais e é enviado', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.change(screen.getByLabelText('Novo PIN'), { target: { value: '111222' } })
    fireEvent.change(screen.getByLabelText('Repita o novo PIN'), { target: { value: '111222' } })
    fireEvent.click(screen.getByRole('button', { name: 'Definir PIN' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'update', memberId: 'a1', pin: '111222' } }))
  })

  it('reativar não pede confirmação', async () => {
    render(<Equipe />)
    await screen.findByText('Gil Gerente')
    fireEvent.click(screen.getByText(/Desativados/))
    fireEvent.click(screen.getByRole('button', { name: 'Editar Carlos Antigo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reativar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'update', memberId: 'c9', active: true } }))
  })

  it('clique duplo em Cadastrar envia um único pedido e mostra Salvando…', async () => {
    let liberar: (v: unknown) => void = () => {}
    h.invoke.mockReturnValue(new Promise((r) => (liberar = r)))
    render(<Equipe />)
    await abrirForm()
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Bia' } })
    fireEvent.change(screen.getByLabelText('Função'), { target: { value: 'atendente' } })
    fireEvent.change(screen.getByLabelText('PIN de 6 dígitos'), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('Repita o PIN'), { target: { value: '123456' } })
    const botao = screen.getByRole('button', { name: 'Cadastrar' })
    fireEvent.click(botao)
    fireEvent.click(botao)
    expect(h.invoke).toHaveBeenCalledTimes(1)
    expect((await screen.findByRole('button', { name: 'Salvando…' }) as HTMLButtonElement).disabled).toBe(true)
    liberar({ data: {}, error: null })
    await screen.findByRole('status')
  })

  it('erro de uma ação na linha aparece dentro do painel dela', async () => {
    h.invoke.mockResolvedValue(erroDaFuncao('forbidden'))
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const painel = screen.getByRole('group', { name: 'Editar Ana Atendente' })
    await waitFor(() => expect(within(painel).getByRole('alert').textContent).toContain('permissão'))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('códigos de validação do servidor têm mensagem própria; corpo sem JSON cai na genérica', async () => {
    h.invoke.mockResolvedValue(erroDaFuncao('invalid_phone'))
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Telefone inválido'))
    h.invoke.mockResolvedValue({ data: null, error: { context: { json: async () => { throw new Error('html') } } } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Tente de novo em instantes'))
    h.invoke.mockRejectedValue(new Error('rede'))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Sem conexão'))
  })

  it('trocar a função envia role no corpo', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.change(screen.getByLabelText('Função de Ana Atendente'), { target: { value: 'cozinha' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'update', memberId: 'a1', name: 'Ana Atendente', phone: null, role: 'cozinha' } }))
  })

  it('dona desativa o Suporte Aprile', async () => {
    render(<Equipe />)
    await screen.findByText('Suporte Z')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Suporte Z' }))
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, desativar' }))
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('staff-admin', { body: { action: 'update', memberId: 's1', active: false } }))
  })

  it('depois do sucesso recarrega a lista, limpa os PINs e fecha a linha ao desativar', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    const antes = h.buscas
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.change(screen.getByLabelText('Novo PIN'), { target: { value: '111222' } })
    fireEvent.change(screen.getByLabelText('Repita o novo PIN'), { target: { value: '111222' } })
    fireEvent.click(screen.getByRole('button', { name: 'Definir PIN' }))
    await waitFor(() => expect(h.buscas).toBeGreaterThan(antes))
    await waitFor(() => expect((screen.getByLabelText('Novo PIN') as HTMLInputElement).value).toBe(''))
    expect((screen.getByLabelText('Repita o novo PIN') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Novo PIN') as HTMLInputElement).type).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, desativar' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Editar Ana Atendente' })).toBeNull())
  })

  it('o foco vai para o painel ao abrir e para Cancelar ao pedir confirmação', async () => {
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancelar' }))
  })

  it('falha ao desativar mostra o erro dentro do painel da linha', async () => {
    h.invoke.mockResolvedValue(erroDaFuncao('forbidden'))
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Desativar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, desativar' }))
    const painel = screen.getByRole('group', { name: 'Editar Ana Atendente' })
    await waitFor(() => expect(within(painel).getByRole('alert').textContent).toContain('permissão'))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('erro de fetch do cliente (com context, sem json) vira mensagem de conexão', async () => {
    h.invoke.mockResolvedValue({ data: null, error: { context: new TypeError('Failed to fetch') } })
    render(<Equipe />)
    await screen.findByText('Ana Atendente')
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana Atendente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Sem conexão'))
  })
})
