import { beforeAll, describe, expect, it, vi } from 'vitest'
import forge from 'node-forge'
import { abrirPfx, cifrar, conferirCertificado, decifrar, ErroCertificado, lerChave, type Certificado } from './certificado.ts'
import { FakeSupabase } from '../fake-supabase.ts'
import { createSupabaseCertStore, handleCertificado, type CertStore, type LinhaCertificado } from './enviar-certificado.ts'

const SENHA = 'senha-de-teste-123'
const CNPJ = '12345678000199'
const R = '11111111-1111-4111-8111-111111111111'
const CHAVE = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))

interface Opcoes { cn: string; ini?: Date; fim?: Date; san?: string; algo?: '3des' | 'aes256' }

function gerarPfx(keys: forge.pki.rsa.KeyPair, o: Opcoes, senha = SENHA): Uint8Array {
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = o.ini ?? new Date('2025-01-01T00:00:00Z')
  cert.validity.notAfter = o.fim ?? new Date('2027-06-30T12:00:00Z')
  const attrs = [{ name: 'commonName', value: o.cn }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  if (o.san) {
    // otherName { OID ICP-Brasil, [0] EXPLICIT OCTET STRING/UTF8 }
    const A = forge.asn1
    const nome = A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [
      A.create(A.Class.UNIVERSAL, A.Type.OID, false, A.oidToDer('2.16.76.1.3.3').getBytes()),
      A.create(A.Class.CONTEXT_SPECIFIC, 0, true, [A.create(A.Class.UNIVERSAL, A.Type.UTF8, false, o.san)]),
    ])
    const san = A.create(A.Class.UNIVERSAL, A.Type.SEQUENCE, true, [nome])
    cert.setExtensions([{ id: '2.5.29.17', name: 'subjectAltName', altNames: [], value: A.toDer(san).getBytes() } as never])
  }
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], senha, { algorithm: o.algo ?? '3des' })
  const der = forge.asn1.toDer(p12).getBytes()
  return Uint8Array.from(der, (c) => c.charCodeAt(0))
}

let pfx: Uint8Array
let pfxSan: Uint8Array
let pfxSemCnpj: Uint8Array
let pfxVencido: Uint8Array
let pfxFuturo: Uint8Array
let pfxAcento: Uint8Array
const SENHA_ACENTO = 'sênha-çã'

beforeAll(() => {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024 })
  pfx = gerarPfx(keys, { cn: `EMPRESA TESTE:${CNPJ}` })
  pfxSan = gerarPfx(keys, { cn: 'EMPRESA SAN', san: '98765432000110' })
  pfxSemCnpj = gerarPfx(keys, { cn: 'FULANO DE TAL' })
  pfxFuturo = gerarPfx(keys, { cn: `EMPRESA TESTE:${CNPJ}`, ini: new Date('2027-01-01T00:00:00Z'), fim: new Date('2028-01-01T00:00:00Z') })
  // como o OpenSSL faz: a senha entra em UTF-8
  pfxAcento = gerarPfx(keys, { cn: `EMPRESA TESTE:${CNPJ}`, algo: 'aes256' }, forge.util.encodeUtf8(SENHA_ACENTO))
  pfxVencido = gerarPfx(keys, { cn: `EMPRESA TESTE:${CNPJ}`, fim: new Date('2026-01-10T00:00:00Z') })
}, 60_000)

describe('cifrar/decifrar', () => {
  it('ida e volta, com IV diferente a cada vez', async () => {
    const dados = new TextEncoder().encode('segredo')
    const a = await cifrar(CHAVE, dados)
    const b = await cifrar(CHAVE, dados)
    expect(a).not.toBe(b)
    expect(new TextDecoder().decode(await decifrar(CHAVE, a))).toBe('segredo')
    expect(atob(a).length).toBe(12 + dados.length + 16)
  })

  it('falha com chave errada ou dado adulterado', async () => {
    const c = await cifrar(CHAVE, new Uint8Array([1, 2, 3]))
    const outra = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)))
    await expect(decifrar(outra, c)).rejects.toBeDefined()
    const bytes = Uint8Array.from(atob(c), (x) => x.charCodeAt(0))
    bytes[bytes.length - 1] ^= 1
    await expect(decifrar(CHAVE, btoa(String.fromCharCode(...bytes)))).rejects.toBeDefined()
  })

  it('chave que não é base64 de 32 bytes é rejeitada', () => {
    expect(() => lerChave('###')).toThrow('FIN_NFE_KEY')
    expect(() => lerChave(btoa('curta'))).toThrow('32 bytes')
    expect(lerChave(CHAVE)).toHaveLength(32)
  })
})

describe('abrirPfx', () => {
  it('lê CNPJ e titular do CN, validade em UTC e PEMs', () => {
    const c = abrirPfx(pfx, SENHA)
    expect(c.cnpj).toBe(CNPJ)
    expect(c.titular).toBe('EMPRESA TESTE')
    expect(c.validoAte).toBe('2027-06-30')
    expect(c.certPem).toContain('BEGIN CERTIFICATE')
    expect(c.keyPem).toContain('PRIVATE KEY')
  })

  it('prefere o CNPJ do SAN (OID 2.16.76.1.3.3)', () => {
    const c = abrirPfx(pfxSan, SENHA)
    expect(c.cnpj).toBe('98765432000110')
    expect(c.titular).toBe('EMPRESA SAN')
  })

  it('senha com acento em pfx moderno (AES) abre pelo retry em UTF-8; senha errada continua errada', () => {
    expect(abrirPfx(pfxAcento, SENHA_ACENTO).cnpj).toBe(CNPJ)
    expect(() => abrirPfx(pfxAcento, 'sênha-errada')).toThrow('Senha errada')
    expect(() => abrirPfx(pfxAcento, 'senha-sem-acento')).toThrow('Senha errada')
  })

  it('senha errada, arquivo que não é pfx, sem CNPJ', () => {
    expect(() => abrirPfx(pfx, 'errada')).toThrow(new ErroCertificado('Senha errada'))
    expect(() => abrirPfx(new TextEncoder().encode('isto não é um certificado'), SENHA)).toThrow('Arquivo não é um certificado A1')
    expect(() => abrirPfx(pfxSemCnpj, SENHA)).toThrow('Certificado sem CNPJ')
  })
})

describe('conferirCertificado', () => {
  const c: Certificado = { cnpj: CNPJ, titular: 'X', validoDe: '2025-01-01', validoAte: '2027-06-30', certPem: '', keyPem: '' }
  it('mesma raiz (filial) passa; outra raiz, vencido e sem CNPJ não', () => {
    expect(conferirCertificado(c, '12345678000270', '2026-12-10')).toBeNull()
    expect(conferirCertificado(c, '99999999000100', '2026-12-10')).toBe('Certificado de outra empresa')
    expect(conferirCertificado(c, CNPJ, '2027-07-01')).toBe('Certificado vencido')
    expect(conferirCertificado(c, CNPJ, '2027-06-30')).toBeNull()
    expect(conferirCertificado(c, CNPJ, '2024-12-31')).toBe('Certificado ainda não é válido')
    expect(conferirCertificado(c, '', '2026-12-10')).toBe('Cadastre o CNPJ do restaurante antes')
  })
})

describe('handleCertificado', () => {
  function deps(admin = true, cnpj: string | null = '12345678000270') {
    const salvos: LinhaCertificado[] = []
    const removidos: string[] = []
    const store: CertStore = {
      restaurante: async (id) => (id === R ? { cnpj, timezone: 'America/Bahia' } : null),
      salvar: async (l) => { salvos.push(l) },
      remover: async (id) => { removidos.push(id) },
    }
    const log = vi.fn()
    return { salvos, removidos, log, podeAdmin: vi.fn(async () => admin), store, chave: CHAVE, agora: () => new Date('2026-12-10T12:00:00Z') }
  }
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
  const enviar = (p: Uint8Array, senha = SENHA) => ({ restaurantId: R, acao: 'enviar', pfxBase64: b64(p), senha })

  it('403 sem admin, sem salvar nem remover', async () => {
    const d = deps(false)
    expect(await handleCertificado(enviar(pfx), d)).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect((await handleCertificado({ restaurantId: R, acao: 'remover' }, d)).status).toBe(403)
    expect(d.salvos).toHaveLength(0)
    expect(d.removidos).toHaveLength(0)
  })

  it('400 para corpo inválido', async () => {
    const d = deps()
    for (const corpo of [null, {}, { restaurantId: R, acao: 'x' }, { restaurantId: R, acao: 'enviar' }, { restaurantId: R, acao: 'enviar', pfxBase64: '%%%', senha: 'a' }]) {
      expect((await handleCertificado(corpo, d)).status).toBe(400)
    }
  })

  it('salva só cifrado e devolve cnpj, titular e validade', async () => {
    const d = deps()
    const r = await handleCertificado(enviar(pfx), d)
    expect(r).toEqual({ status: 200, body: { cnpj: CNPJ, titular: 'EMPRESA TESTE', validoAte: '2027-06-30' } })
    expect(d.salvos).toHaveLength(1)
    const s = d.salvos[0]
    expect(s.restaurantId).toBe(R)
    const guardado = JSON.stringify(s)
    expect(guardado).not.toContain(SENHA)
    expect(guardado).not.toContain(b64(pfx))
    expect(guardado).not.toContain(b64(pfx).slice(0, 40))
    expect(await decifrar(CHAVE, s.pfxCifrado)).toEqual(pfx)
    expect(new TextDecoder().decode(await decifrar(CHAVE, s.senhaCifrada))).toBe(SENHA)
    expect(JSON.stringify(d.log.mock.calls)).not.toContain(SENHA)
  })

  it('422 com o motivo para cada problema do certificado', async () => {
    const motivo = async (d: ReturnType<typeof deps>, p: Uint8Array, senha?: string) => {
      const r = await handleCertificado(enviar(p, senha), d)
      expect(r.status).toBe(422)
      return (r.body as { erro: string }).erro
    }
    expect(await motivo(deps(), pfx, 'errada')).toBe('Senha errada')
    expect(await motivo(deps(), new TextEncoder().encode('lixo'))).toBe('Arquivo não é um certificado A1')
    expect(await motivo(deps(), pfxVencido)).toBe('Certificado vencido')
    expect(await motivo(deps(true, '99999999000100'), pfx)).toBe('Certificado de outra empresa')
    expect(await motivo(deps(true, null), pfx)).toBe('Cadastre o CNPJ do restaurante antes')
    expect(await motivo(deps(), pfxFuturo)).toBe('Certificado ainda não é válido')
    expect(await motivo(deps(), pfxSemCnpj)).toBe('Certificado sem CNPJ')
    const sem = deps(true, null)
    const abrir = vi.spyOn(forge.pkcs12, 'pkcs12FromAsn1')
    abrir.mockClear()
    expect(await motivo(sem, pfx)).toBe('Cadastre o CNPJ do restaurante antes')
    expect(abrir).not.toHaveBeenCalled() // checado antes de abrir o pfx
    abrir.mockRestore()
    const d = deps()
    expect(await motivo(d, new Uint8Array(50 * 1024 + 1))).toBe('Arquivo grande demais')
    expect(d.salvos).toHaveLength(0)
  })

  it('remover apaga o certificado (o store guarda o NSU)', async () => {
    const d = deps()
    expect(await handleCertificado({ restaurantId: R, acao: 'remover' }, d)).toEqual({ status: 200, body: { ok: true } })
    expect(d.removidos).toEqual([R])
  })
})

describe('createSupabaseCertStore', () => {
  it('remover apaga o certificado e guarda o NSU, limpando só status, erro e próxima busca', async () => {
    const db = new FakeSupabase()
    db.tables.fin_nfe_certificados = [{ restaurant_id: R, cnpj: CNPJ }, { restaurant_id: 'outro', cnpj: CNPJ }]
    db.tables.fin_nfe_sync = [{
      restaurant_id: R, ult_nsu: '000000000000042', max_nsu: '000000000000050', ultima_em: '2026-12-09T10:00:00Z',
      proxima_em: '2026-12-09T11:00:00Z', ultimo_status: '138', ultimo_erro: 'SEFAZ fora do ar', notas_ultima: 2,
    }]
    await createSupabaseCertStore(db as never).remover(R)
    expect(db.tables.fin_nfe_certificados).toEqual([{ restaurant_id: 'outro', cnpj: CNPJ }])
    expect(db.tables.fin_nfe_sync[0]).toMatchObject({
      ult_nsu: '000000000000042', max_nsu: '000000000000050', proxima_em: null, ultimo_status: null, ultimo_erro: null,
    })
  })
})
