import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  atendente: '00000000-0000-0000-0000-00000000000c',
  cozinha: '00000000-0000-0000-0000-00000000000d',
  donaB: '00000000-0000-0000-0000-00000000000e',
}

// Terça-feira 2026-12-15 em America/Bahia (UTC-3, sem horário de verão).
const DAY = '2026-12-15'
const L = (hhmm: string, date = DAY) => `${date}T${hhmm}:00-03:00`
const NOW = '2026-12-01T12:00:00-03:00'

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

describe('reservas no banco', () => {
  let t: Db
  let a: string
  let b: string

  const check = async (at: string, party: number, source = 'bot', now = NOW, ignore: string | null = null) =>
    (await t.db.query<{ ok: boolean; reason: string | null }>(
      `select * from check_reservation($1, $2, $3, $4, $5, $6)`, [a, at, party, source, ignore, now])).rows[0]

  const book = async (at: string, party: number, o: { source?: string; force?: boolean; now?: string; phone?: string; conv?: string | null } = {}) =>
    (await t.db.query<{ id: string }>(
      `select book_reservation($1, $2, $3, 'Ana', $4, '', $5, $6, $7, $8) as id`,
      [a, at, party, o.phone ?? '5573999990000', o.source ?? 'bot', o.conv ?? null, o.force ?? false, o.now ?? NOW])).rows[0].id

  const row = async (id: string) => {
    await t.db.exec('reset role')
    return (await t.db.query<{ starts_at: Date; party: number; status: string; phone: string; created_by: string | null; updated_at: Date }>(
      `select * from reservations where id = $1`, [id])).rows[0]
  }

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone, timezone) values ('A', 'ia', '1', 'America/Bahia') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.atendente, 'atendente')
    await membro(t, a, U.cozinha, 'cozinha')
    await membro(t, b, U.donaB, 'dona')
    // Sem linha em reservation_settings: valem os padrões (faixa 30, mesa 90, bot até 8).
    await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 2, '19:00', '21:30', 30)`, [a])
  })

  describe('lotação', () => {
    it('20 às 19:00 + 10 às 19:30 cabem; mais 1 às 20:00 lota; às 21:00 cabe', async () => {
      await t.as(U.atendente)
      await book(L('19:00'), 20, { source: 'manual' })
      await book(L('19:30'), 10, { source: 'manual' })
      await t.asService()
      expect(await check(L('20:00'), 1)).toEqual({ ok: false, reason: 'lotado' })
      await expect(book(L('20:00'), 1)).rejects.toThrow('lotado')
      expect(await check(L('21:00'), 1)).toEqual({ ok: true, reason: null })
      await book(L('21:00'), 1)
    })

    it('fora da janela: 19:15, 22:00 e segunda-feira', async () => {
      await t.asService()
      expect((await check(L('19:15'), 2)).reason).toBe('fora_da_janela')
      expect((await check(L('22:00'), 2)).reason).toBe('fora_da_janela')
      expect((await check(L('19:00', '2026-12-14'), 2)).reason).toBe('fora_da_janela')
      await t.as(U.atendente)
      expect((await check(L('19:15'), 2, 'manual')).reason).toBe('fora_da_janela')
      await expect(book(L('22:00'), 2, { source: 'manual' })).rejects.toThrow('fora_da_janela')
    })

    it('grupo grande só para o bot; force só por dona/gerente/suporte', async () => {
      await t.asService()
      expect((await check(L('19:00'), 9)).reason).toBe('grupo_grande')
      await expect(book(L('19:00'), 9)).rejects.toThrow('grupo_grande')
      await expect(book(L('19:00'), 9, { force: true })).rejects.toThrow()
      await t.as(U.atendente)
      expect(await check(L('19:00'), 9, 'manual')).toEqual({ ok: true, reason: null })
      await book(L('19:00'), 30, { source: 'manual' })
      await expect(book(L('19:00'), 9, { source: 'manual' })).rejects.toThrow('lotado')
      await expect(book(L('19:00'), 9, { source: 'manual', force: true })).rejects.toThrow()
      await t.as(U.gerente)
      const id = await book(L('19:00'), 9, { source: 'manual', force: true })
      const r = await row(id)
      expect(r.party).toBe(9)
      expect(r.created_by).toBe(U.gerente)
    })

    it('bloqueio 20:00–21:00 recusa às 20:00', async () => {
      await t.db.query(`insert into reservation_blocks (restaurant_id, starts_at, ends_at, reason) values ($1, $2, $3, 'evento')`, [a, L('20:00'), L('21:00')])
      await t.asService()
      expect((await check(L('20:00'), 2)).reason).toBe('bloqueado')
      await t.as(U.gerente)
      expect((await check(L('20:00'), 2, 'manual')).reason).toBe('bloqueado')
      await expect(book(L('20:00'), 2, { source: 'manual', force: true })).rejects.toThrow('bloqueado')
    })

    it('antecedência: mínimo 2 h e máximo 30 dias, só para o bot', async () => {
      await t.asService()
      expect((await check(L('19:00'), 2, 'bot', L('18:30'))).reason).toBe('antecedencia')
      expect((await check(L('19:00'), 2, 'bot', L('17:00'))).ok).toBe(true)
      expect((await check(L('19:00'), 2, 'bot', L('19:00', '2026-11-14'))).reason).toBe('antecedencia')
      expect((await check(L('19:00'), 2, 'bot', L('19:00', '2026-11-15'))).ok).toBe(true)
      await t.as(U.atendente)
      expect((await check(L('19:00'), 2, 'manual', L('18:30'))).ok).toBe(true)
    })

    it('janela até 23:30: reserva às 23:30 ocupa 00:00 e 00:30 do dia seguinte com os lugares do dia', async () => {
      await t.db.query(`update reservation_windows set ends = '23:30' where restaurant_id = $1`, [a])
      // Quarta com mais lugares não muda a conta das faixas que vêm da terça.
      await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 3, '19:00', '21:30', 100)`, [a])
      await t.as(U.atendente)
      await book(L('23:00'), 29, { source: 'manual' })
      await t.asService()
      expect((await check(L('23:30'), 2)).reason).toBe('lotado')
      await book(L('23:30'), 1)
      await t.as(U.atendente)
      const { rows } = await t.db.query<{ slot: Date; seats: number }>(`select * from reserved_seats_by_slot($1, $2)`, [a, DAY])
      const m = new Map(rows.map((r) => [new Date(r.slot).toISOString(), r.seats]))
      expect(m.get(new Date(L('19:00')).toISOString())).toBe(0)
      expect(m.get(new Date(L('23:30')).toISOString())).toBe(30)
      expect(m.get(new Date(L('00:00', '2026-12-16')).toISOString())).toBe(30)
      expect(m.get(new Date(L('00:30', '2026-12-16')).toISOString())).toBe(1)
      expect(m.has(new Date(L('01:00', '2026-12-16')).toISOString())).toBe(false)
      expect(rows[0].slot.toISOString()).toBe(new Date(L('19:00')).toISOString())
    })

    it('grupo que cabe em 23:00/23:30 mas estoura só na sobra 00:00 usa os lugares da terça', async () => {
      await t.db.query(`update reservation_windows set ends = '23:30' where restaurant_id = $1`, [a])
      await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 3, '19:00', '21:30', 100)`, [a])
      // Linha gravada direto (sem as funções) que ocupa só 00:00–01:30 de quarta, fora de qualquer janela.
      await t.db.query(`insert into reservations (restaurant_id, name, phone, party, starts_at, source) values ($1, 'x', '1', 5, $2, 'manual')`,
        [a, L('00:00', '2026-12-16')])
      await t.as(U.atendente)
      // 23:30: faixa 23:30 tem 26 (cabe); 00:00 tem 26 + 5 = 31 > 30 da terça.
      expect((await check(L('23:30'), 26, 'manual')).reason).toBe('lotado')
      expect((await check(L('23:30'), 25, 'manual')).ok).toBe(true)
    })

    it('"hoje" no fuso: 22:00 UTC (19:00 local) aceita 21:30 local de hoje e amanhã às 21:30 é outro dia', async () => {
      const now = '2026-12-15T22:00:00Z'
      await t.asService()
      expect(await check(L('21:30'), 2, 'bot', now)).toEqual({ ok: true, reason: null })
      expect((await check(L('21:30', '2026-12-16'), 2, 'bot', now)).reason).toBe('fora_da_janela')
      await book(L('21:30'), 2, { now })
      const { rows } = await t.db.query<{ slot: Date; seats: number }>(`select * from reserved_seats_by_slot($1, $2)`, [a, DAY])
      expect(rows.find((r) => r.slot.toISOString() === '2026-12-16T00:30:00.000Z')?.seats).toBe(2)
    })
  })

  describe('alterar, cancelar e situação', () => {
    it('cancelar libera os lugares', async () => {
      await t.asService()
      const id = await book(L('19:00'), 8)
      await t.as(U.atendente)
      await book(L('19:00'), 22, { source: 'manual' })
      expect((await check(L('19:00'), 1, 'manual')).reason).toBe('lotado')
      await t.db.query(`select cancel_reservation($1)`, [id])
      expect((await check(L('19:00'), 8, 'manual')).ok).toBe(true)
      expect((await row(id)).status).toBe('cancelada')
    })

    it('mudar para horário lotado falha sem alterar a reserva; a própria reserva não conta', async () => {
      await t.as(U.atendente)
      await book(L('20:30'), 30, { source: 'manual' })
      const id = await book(L('19:00'), 4, { source: 'manual' })
      await t.as(U.atendente)
      await expect(t.db.query(`select change_reservation($1, $2, $3, false, $4)`, [id, L('20:00'), 4, NOW])).rejects.toThrow('lotado')
      const r = await row(id)
      expect(new Date(r.starts_at).toISOString()).toBe(new Date(L('19:00')).toISOString())
      expect(r.party).toBe(4)
      await t.as(U.atendente)
      await book(L('19:00'), 20, { source: 'manual' })
      // 24 às 19:00 (com ela); aumentar para 10 dá 30, cabe porque ela mesma não conta em dobro.
      await t.as(U.atendente)
      await t.db.query(`select change_reservation($1, $2, $3, false, $4)`, [id, L('19:00'), 10, NOW])
      expect((await row(id)).party).toBe(10)
    })

    it('situações aceitas e updated_at', async () => {
      await t.as(U.atendente)
      const id = await book(L('19:00'), 4, { source: 'manual' })
      // Recua updated_at (sem o trigger) para a asserção poder falhar.
      await t.db.exec('reset role')
      await t.db.exec(`set session_replication_role = replica`)
      await t.db.query(`update reservations set updated_at = '2000-01-01T00:00:00Z' where id = $1`, [id])
      await t.db.exec(`set session_replication_role = origin`)
      const before = (await row(id)).updated_at
      expect(new Date(before).toISOString()).toBe('2000-01-01T00:00:00.000Z')
      await t.as(U.atendente)
      await expect(t.db.query(`select set_reservation_status($1, 'sumiu')`, [id])).rejects.toThrow()
      await t.db.query(`select set_reservation_status($1, 'chegou')`, [id])
      const r = await row(id)
      expect(r.status).toBe('chegou')
      expect(new Date(r.updated_at).getTime()).toBeGreaterThan(new Date(before).getTime())
    })

    it('reativar uma cancelada num horário lotado falha', async () => {
      await t.as(U.atendente)
      const id = await book(L('19:00'), 4, { source: 'manual' })
      await t.db.query(`select cancel_reservation($1)`, [id])
      await book(L('19:00'), 30, { source: 'manual' })
      await expect(t.db.query(`select set_reservation_status($1, 'confirmada')`, [id])).rejects.toThrow('lotado')
      expect((await row(id)).status).toBe('cancelada')
    })
  })

  describe('free_slots_near', () => {
    it('com 19:30 lotado devolve até 3 horários do mesmo dia, o mais próximo primeiro', async () => {
      await t.as(U.atendente)
      await book(L('19:00'), 20, { source: 'manual' })
      await book(L('19:30'), 10, { source: 'manual' })
      await t.asService()
      expect((await check(L('19:30'), 6)).reason).toBe('lotado')
      const { rows } = await t.db.query<{ s: Date }>(`select free_slots_near($1, $2, 6, 3, $3) as s`, [a, L('19:30'), NOW])
      expect(rows.map((r) => r.s.toISOString())).toEqual([L('20:30'), L('21:00'), L('21:30')].map((x) => new Date(x).toISOString()))
      const one = await t.db.query(`select free_slots_near($1, $2, 6, 1, $3) as s`, [a, L('19:30'), NOW])
      expect(one.rows).toHaveLength(1)
    })
  })

  describe('permissões', () => {
    it('equipe não usa origem bot; cozinha, outro restaurante e anônimo não reservam', async () => {
      await t.as(U.atendente)
      await expect(check(L('19:00'), 2, 'bot')).rejects.toThrow()
      await expect(book(L('19:00'), 2, { source: 'bot' })).rejects.toThrow()
      for (const u of [U.cozinha, U.donaB]) {
        await t.as(u)
        await expect(check(L('19:00'), 2, 'manual')).rejects.toThrow()
        await expect(book(L('19:00'), 2, { source: 'manual' })).rejects.toThrow()
        await expect(t.db.query(`select * from reserved_seats_by_slot($1, $2)`, [a, DAY])).rejects.toThrow()
      }
      await t.as(null)
      await expect(book(L('19:00'), 2, { source: 'manual' })).rejects.toThrow()
    })

    it('telefone só com dígitos, conversa do mesmo restaurante e origem gravada', async () => {
      const conv = (await t.db.query<{ id: string }>(`insert into conversations (restaurant_id, phone) values ($1, '5573999990000') returning id`, [a])).rows[0].id
      const convB = (await t.db.query<{ id: string }>(`insert into conversations (restaurant_id, phone) values ($1, '5573999990001') returning id`, [b])).rows[0].id
      await t.asService()
      const id = await book(L('19:00'), 2, { phone: '+55 (73) 99999-0000', conv })
      await t.asService()
      await expect(book(L('19:00'), 2, { conv: convB })).rejects.toThrow()
      const r = await row(id)
      expect(r.phone).toBe('5573999990000')
      expect(r.created_by).toBeNull()
    })

    it('RLS: equipe lê reservas e não grava direto; cozinha não vê; config só dona/gerente/suporte', async () => {
      await t.asService()
      await book(L('19:00'), 2)
      await t.as(U.atendente)
      expect((await t.db.query('select id from reservations')).rows).toHaveLength(1)
      expect((await t.db.query('select restaurant_id from reservation_windows')).rows).toHaveLength(1)
      await expect(t.db.query(`insert into reservations (restaurant_id, name, phone, party, starts_at, source) values ($1, 'x', '1', 1, now(), 'manual')`, [a])).rejects.toThrow()
      await expect(t.db.query(`update reservations set party = 50`)).rejects.toThrow()
      await expect(t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 3, '19:00', '21:00', 10)`, [a])).rejects.toThrow()
      await t.as(U.cozinha)
      expect((await t.db.query('select id from reservations')).rows).toHaveLength(0)
      await t.as(U.donaB)
      expect((await t.db.query('select id from reservations')).rows).toHaveLength(0)
      await t.as(U.gerente)
      await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 3, '19:00', '21:00', 10)`, [a])
      // A linha de configuração já existe (criada com os padrões na primeira consulta): upsert.
      await t.db.query(`insert into reservation_settings (restaurant_id, table_minutes) values ($1, 120)
        on conflict (restaurant_id) do update set table_minutes = excluded.table_minutes`, [a])
      await t.db.query(`insert into reservation_blocks (restaurant_id, starts_at, ends_at, reason) values ($1, now(), now() + interval '1 hour', 'x')`, [a])
      await t.as(U.donaB)
      await expect(t.db.query(`insert into reservation_settings (restaurant_id) values ($1)`, [a])).rejects.toThrow()
      expect((await t.db.query(`update reservation_settings set table_minutes = 1 returning restaurant_id`)).rows).toHaveLength(0)
      await t.as(null)
      await expect(t.db.query('select id from reservations')).rejects.toThrow()
    })
  })

  describe('ajustes da revisão', () => {
    it('force = null não pula a lotação nem a permissão', async () => {
      await t.as(U.atendente)
      await book(L('19:00'), 30, { source: 'manual' })
      await expect(t.db.query(`select book_reservation($1, $2, 50, 'X', '1', '', 'manual', null, null, $3)`, [a, L('19:00'), NOW]))
        .rejects.toThrow('lotado')
      const id = await book(L('21:30'), 2, { source: 'manual' })
      await t.as(U.atendente)
      await expect(t.db.query(`select change_reservation($1, $2, 50, null, $3)`, [id, L('19:00'), NOW])).rejects.toThrow('lotado')
      await t.asService()
      await expect(t.db.query(`select book_reservation($1, $2, 20, 'X', '1', '', 'bot', null, null, $3)`, [a, L('21:00'), NOW]))
        .rejects.toThrow('grupo_grande')
    })

    it('p_now = null usa now() e não pula a antecedência', async () => {
      await t.asService()
      expect((await check('2028-12-12T19:00:00-03:00', 2, 'bot', null as unknown as string)).reason).toBe('antecedencia')
    })

    it('reativar falha por qualquer razão (bloqueio) e confere a lotação', async () => {
      await t.as(U.atendente)
      const id = await book(L('20:00'), 4, { source: 'manual' })
      await t.db.query(`select cancel_reservation($1)`, [id])
      await t.db.exec('reset role')
      await t.db.query(`insert into reservation_blocks (restaurant_id, starts_at, ends_at) values ($1, $2, $3)`, [a, L('20:00'), L('21:00')])
      await t.as(U.atendente)
      await expect(t.db.query(`select set_reservation_status($1, 'confirmada')`, [id])).rejects.toThrow('bloqueado')
      expect((await row(id)).status).toBe('cancelada')
    })

    it('equipe altera reserva do bot a menos de 2 h e acima do limite do bot (verifica como manual)', async () => {
      await t.asService()
      const id = await book(L('19:00'), 4)
      await t.as(U.atendente)
      await t.db.query(`select change_reservation($1, $2, $3, false, $4)`, [id, L('19:00'), 12, L('18:30')])
      const r = await row(id)
      expect(r.party).toBe(12)
    })

    it('service role lê reservations direto (BYPASSRLS como no Supabase)', async () => {
      await t.asService()
      await book(L('19:00'), 2)
      await t.asService()
      expect((await t.db.query('select id from reservations')).rows).toHaveLength(1)
    })

    describe('almoço e jantar no mesmo dia', () => {
      beforeEach(async () => {
        await t.db.query(`delete from reservation_windows`)
        await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values
          ($1, 2, '12:00', '14:30', 20), ($1, 2, '19:00', '22:00', 40)`, [a])
      })

      it('cada janela com seus lugares; fora das duas é fora_da_janela', async () => {
        await t.as(U.atendente)
        await book(L('12:00'), 20, { source: 'manual' })
        expect((await check(L('12:00'), 1, 'manual')).reason).toBe('lotado')
        await book(L('19:00'), 40, { source: 'manual' })
        expect((await check(L('19:00'), 1, 'manual')).reason).toBe('lotado')
        expect((await check(L('14:30'), 1, 'manual')).ok).toBe(true)
        expect((await check(L('22:00'), 1, 'manual')).ok).toBe(true)
        expect((await check(L('15:00'), 1, 'manual')).reason).toBe('fora_da_janela')
        expect((await check(L('22:30'), 1, 'manual')).reason).toBe('fora_da_janela')
      })

      it('janelas que se sobrepõem no mesmo dia são recusadas', async () => {
        await expect(t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 2, '14:00', '15:00', 10)`, [a])).rejects.toThrow()
        await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values ($1, 3, '14:00', '15:00', 10)`, [a])
      })

      it('free_slots_near e reserved_seats_by_slot cobrem as duas janelas', async () => {
        await t.as(U.atendente)
        await book(L('12:00'), 20, { source: 'manual' })
        await book(L('13:30'), 10, { source: 'manual' })
        await book(L('14:30'), 10, { source: 'manual' })
        const { rows } = await t.db.query<{ s: Date }>(`select free_slots_near($1, $2, 2, 3, $3) as s`, [a, L('14:00'), NOW])
        expect(rows.map((r) => r.s.toISOString())).toEqual([L('19:00'), L('19:30'), L('20:00')].map((x) => new Date(x).toISOString()))
        const seats = await t.db.query<{ slot: Date; seats: number }>(`select * from reserved_seats_by_slot($1, $2)`, [a, DAY])
        const m = new Map(seats.rows.map((r) => [r.slot.toISOString(), r.seats]))
        const at = (h: string) => m.get(new Date(L(h)).toISOString())
        expect(at('12:00')).toBe(20)
        expect(at('14:30')).toBe(20)
        expect(at('15:00')).toBe(10) // sobra do almoço
        expect(at('15:30')).toBe(10)
        expect(at('16:00')).toBeUndefined()
        expect(at('19:00')).toBe(0)
        expect(at('22:00')).toBe(0)
        expect(at('22:30')).toBeUndefined()
      })
    })

    it('faixa de sobra ocupada por reservas de duas janelas usa o maior número de lugares', async () => {
      await t.db.query(`delete from reservation_windows`)
      await t.db.query(`insert into reservation_windows (restaurant_id, weekday, starts, ends, seats) values
        ($1, 2, '12:00', '12:00', 10), ($1, 2, '12:30', '12:30', 30)`, [a])
      await t.as(U.atendente)
      await book(L('12:30'), 20, { source: 'manual' })
      // 13:00 é sobra das duas (10 e 30 lugares): 20 + 10 cabem em 30, não nos 10 da janela das 12:00.
      await book(L('12:00'), 10, { source: 'manual' })
      expect((await check(L('12:00'), 1, 'manual')).reason).toBe('lotado')
    })
  })

  describe('bot_metrics', () => {
    it('conta reservas do bot no período', async () => {
      await t.asService()
      await book(L('19:00'), 2)
      await t.as(U.atendente)
      await book(L('19:30'), 2, { source: 'manual' })
      const m = (await t.db.query<{ bot_reservations: number }>(`select * from bot_metrics($1, $2)`, [a, '2026-01-01T00:00:00Z'])).rows[0]
      expect(Number(m.bot_reservations)).toBe(1)
    })
  })
})
