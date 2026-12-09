import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  atendente: '00000000-0000-0000-0000-00000000000b',
  cozinha: '00000000-0000-0000-0000-00000000000c',
  donaB: '00000000-0000-0000-0000-00000000000d',
}

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

describe('banco do bot', () => {
  let t: Db
  let a: string
  let b: string
  let conv: string

  const msg = (direction: string, at: string, c = conv) =>
    t.db.query(`insert into messages (conversation_id, direction, text, created_at) values ($1, $2, 'x', $3)`, [c, direction, at])
  const metrics = async (rid = a, since = '2026-01-01T00:00:00Z') =>
    (await t.db.query<Record<string, string | number | null>>(`select * from bot_metrics($1, $2)`, [rid, since])).rows[0]

  beforeEach(async () => {
    t = await createTestDb()
    const ra = await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone, timezone) values ('A', 'ia', '1', 'America/Bahia') returning id`)
    const rb = await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)
    a = ra.rows[0].id
    b = rb.rows[0].id
    await t.db.query(`insert into restaurant_secrets values ($1, 'ta'), ($2, 'tb')`, [a, b])
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.atendente, 'atendente')
    await membro(t, a, U.cozinha, 'cozinha')
    await membro(t, b, U.donaB, 'dona')
    conv = (await t.db.query<{ id: string }>(`insert into conversations (restaurant_id, phone) values ($1, '5573999990000') returning id`, [a])).rows[0].id
  })

  describe('bot_metrics', () => {
    it('média do tempo de resposta e total de respostas', async () => {
      await msg('client', '2026-11-20T21:00:00Z')
      await msg('bot', '2026-11-20T21:00:04Z')
      await msg('client', '2026-11-20T21:10:00Z')
      await msg('bot', '2026-11-20T21:10:08Z')
      await t.as(U.dona)
      const m = await metrics()
      expect(Number(m.replies)).toBe(2)
      expect(Number(m.avg_reply_seconds)).toBe(6)
      expect(Number(m.bot_reservations)).toBe(0)
    })

    it('mensagem às 03:00 locais com horário 18–23 é fora do horário', async () => {
      await t.db.query(`insert into opening_hours (restaurant_id, weekday, opens, closes) select $1, d, '18:00', '23:00' from generate_series(0, 6) d`, [a])
      await msg('client', '2026-11-20T06:00:00Z') // 03:00 em America/Bahia (UTC-3)
      await msg('client', '2026-11-20T22:00:00Z') // 19:00 local, dentro
      await t.as(U.dona)
      expect(Number((await metrics()).after_hours)).toBe(1)
    })

    it('faixa 18:00–02:00 conta 01:00 do dia seguinte como dentro', async () => {
      // sexta (5) 18:00–02:00; 01:00 de sábado local = 04:00Z de 2026-11-21
      await t.db.query(`insert into opening_hours (restaurant_id, weekday, opens, closes) values ($1, 5, '18:00', '02:00')`, [a])
      await msg('client', '2026-11-21T04:00:00Z')
      await t.as(U.dona)
      expect(Number((await metrics()).after_hours)).toBe(0)
      await t.as(null).catch(() => {})
    })

    it('01:00 de sábado fica fora quando a faixa de sexta termina 23:00', async () => {
      await t.db.query(`insert into opening_hours (restaurant_id, weekday, opens, closes) values ($1, 5, '18:00', '23:00')`, [a])
      await msg('client', '2026-11-21T04:00:00Z')
      await t.as(U.dona)
      expect(Number((await metrics()).after_hours)).toBe(1)
    })

    it('sem horário cadastrado, after_hours é 0', async () => {
      await msg('client', '2026-11-20T06:00:00Z')
      await t.as(U.dona)
      expect(Number((await metrics()).after_hours)).toBe(0)
    })

    it('conta passagens no período', async () => {
      await t.db.query(`insert into handoffs (restaurant_id, conversation_id, reason, last_text) values ($1, $2, 'r', 't')`, [a, conv])
      await t.as(U.atendente)
      expect(Number((await metrics()).handoffs)).toBe(1)
      expect(Number((await metrics(a, '2999-01-01T00:00:00Z')).handoffs)).toBe(0)
    })

    it('cozinha e outro restaurante não consultam', async () => {
      await t.as(U.cozinha)
      await expect(metrics()).rejects.toThrow()
      await t.as(U.donaB)
      await expect(metrics()).rejects.toThrow()
      await t.as(null)
      await expect(metrics()).rejects.toThrow()
    })
  })

  describe('return_to_bot', () => {
    beforeEach(async () => {
      await t.db.query(`update conversations set paused_until = now() + interval '1 hour' where id = $1`, [conv])
    })
    it('atendente zera a pausa', async () => {
      await t.as(U.atendente)
      await t.db.query(`select return_to_bot($1)`, [conv])
      await t.as(null).catch(() => {})
      await t.db.exec('reset role')
      const { rows } = await t.db.query<{ paused_until: string | null }>(`select paused_until from conversations where id = $1`, [conv])
      expect(rows[0].paused_until).toBeNull()
    })
    it('cozinha lança erro e a pausa fica', async () => {
      await t.as(U.cozinha)
      await expect(t.db.query(`select return_to_bot($1)`, [conv])).rejects.toThrow()
      await t.db.exec('reset role')
      const { rows } = await t.db.query<{ paused_until: string | null }>(`select paused_until from conversations where id = $1`, [conv])
      expect(rows[0].paused_until).not.toBeNull()
    })
  })

  describe('handoffs e horário (RLS)', () => {
    let h: string
    beforeEach(async () => {
      h = (await t.db.query<{ id: string }>(`insert into handoffs (restaurant_id, conversation_id, reason, last_text) values ($1, $2, 'r', 't') returning id`, [a, conv])).rows[0].id
      await t.db.query(`insert into opening_hours (restaurant_id, weekday, opens, closes) values ($1, 1, '18:00', '23:00')`, [a])
    })
    it('atendente lê e marca como visto', async () => {
      await t.as(U.atendente)
      expect((await t.db.query('select id from handoffs')).rows).toHaveLength(1)
      await t.db.query(`update handoffs set seen_at = now() where id = $1`, [h])
      const { rows } = await t.db.query<{ seen_at: string | null }>(`select seen_at from handoffs`)
      expect(rows[0].seen_at).not.toBeNull()
    })
    it('atendente não altera o motivo', async () => {
      await t.as(U.atendente)
      await expect(t.db.query(`update handoffs set reason = 'outro' where id = $1`, [h])).rejects.toThrow()
    })
    it('cozinha e outro restaurante não veem passagens', async () => {
      await t.as(U.cozinha)
      expect((await t.db.query('select id from handoffs')).rows).toHaveLength(0)
      await t.as(U.donaB)
      expect((await t.db.query('select id from handoffs')).rows).toHaveLength(0)
      expect((await t.db.query('select id from opening_hours')).rows).toHaveLength(0)
    })
    it('anônimo não lê nada', async () => {
      await t.as(null)
      await expect(t.db.query('select id from handoffs')).rejects.toThrow()
    })
    it('membro lê o horário do próprio restaurante', async () => {
      await t.as(U.cozinha)
      expect((await t.db.query('select id from opening_hours')).rows).toHaveLength(1)
    })
  })

  it('token da instância continua inacessível ao navegador', async () => {
    await t.as(U.dona)
    await expect(t.db.query('select * from restaurant_secrets')).rejects.toThrow()
  })
})
