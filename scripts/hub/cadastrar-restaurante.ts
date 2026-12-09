// Cadastra um restaurante no Hub: restaurante + código, segredo da instância, configuração de reservas,
// convite da Dona e membro "Suporte Aprile". Pode rodar de novo com segurança.
// Uso:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... HUB_URL=https://<usuario>.github.io/<repo>/aprile/app/ \
//   [APRILE_SUPORTE_EMAIL=suporte@...] npx tsx scripts/hub/cadastrar-restaurante.ts \
//     --nome "Nome" --dona-nome "Maria" --dona-email maria@x.com [--cnpj ...] [--tz America/Bahia] \
//     [--instancia <id-uazapi> --token <token-da-instancia>] [--telefone-equipe 5571...] [--sem-convite-dona]
//   ou --arquivo restaurante.json (chaves: name, cnpj, timezone, donaName, donaEmail, instance, instanceToken, teamPhone)
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { cadastrar, validateInput } from './cadastro.ts'

const { values: v } = parseArgs({
  options: {
    arquivo: { type: 'string' }, nome: { type: 'string' }, cnpj: { type: 'string' }, tz: { type: 'string' },
    'dona-nome': { type: 'string' }, 'dona-email': { type: 'string' }, instancia: { type: 'string' },
    token: { type: 'string' }, 'telefone-equipe': { type: 'string' }, 'sem-convite-dona': { type: 'boolean' },
  },
})
const fromFile = v.arquivo ? (JSON.parse(readFileSync(v.arquivo, 'utf8')) as Record<string, unknown>) : {}
const raw = {
  ...fromFile,
  ...(v.nome && { name: v.nome }), ...(v.cnpj && { cnpj: v.cnpj }), ...(v.tz && { timezone: v.tz }),
  ...(v['dona-nome'] && { donaName: v['dona-nome'] }), ...(v['dona-email'] && { donaEmail: v['dona-email'] }),
  ...(v.instancia && { instance: v.instancia }), ...(v.token && { instanceToken: v.token }),
  ...(v['telefone-equipe'] && { teamPhone: v['telefone-equipe'] }),
}

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, hubUrl = process.env.HUB_URL
if (!url || !key || !hubUrl) {
  console.error('Defina SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e HUB_URL (endereço do app, terminado em /aprile/app/)')
  process.exit(1)
}
let input
try {
  input = validateInput(raw)
} catch (e) {
  console.error((e as Error).message)
  process.exit(1)
}

const db = createClient(url, key, { auth: { persistSession: false } })
const r = await cadastrar(db, input, {
  hubUrl,
  suporteEmail: process.env.APRILE_SUPORTE_EMAIL || null,
  semConviteDona: v['sem-convite-dona'] ?? false,
  log: (m) => console.log(m),
})
console.log(`\n${r.created ? 'Restaurante criado' : 'Restaurante já existia'}: ${input.name}`)
console.log(`Código do restaurante: ${r.code}`)
console.log('\nPróximos passos:')
console.log(v['sem-convite-dona']
  ? '- A Dona ainda não recebeu e-mail. Quando autorizar, mande o acesso (recuperar senha) para o e-mail dela.'
  : '- A Dona abre o convite no e-mail, define a senha e entra no app.')
console.log('- Atendentes e cozinha entram com código + nome + PIN (a Dona os cadastra na página Equipe).')
console.log('- Janelas de reserva ainda não foram criadas: ficam para quando o módulo Reservas for ligado.')
if (!input.instanceToken) console.log('- WhatsApp: instância/token não informados; rode de novo com --instancia e --token quando houver.')
