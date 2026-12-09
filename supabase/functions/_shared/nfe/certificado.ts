// Certificado A1 (ICP-Brasil): cifra em repouso (AES-256-GCM), leitura do .pfx e conferência com o restaurante.
// Nada aqui registra senha, .pfx ou PEM; as mensagens de erro são fixas.
import forge from 'node-forge'

export class ErroCertificado extends Error {
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'ErroCertificado'
  }
}

export interface Certificado {
  cnpj: string
  titular: string
  /** Início da validade, AAAA-MM-DD (UTC). */
  validoDe: string
  /** Fim da validade, AAAA-MM-DD (UTC). */
  validoAte: string
  certPem: string
  keyPem: string
}

const OID_CNPJ_ICP = '2.16.76.1.3.3'
const IV_BYTES = 12

// --- cifra -----------------------------------------------------------------------------------

const deB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const paraB64 = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s)
}

/** Confere que a chave (FIN_NFE_KEY) é base64 de exatamente 32 bytes; devolve os bytes. */
export function lerChave(chaveB64: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = deB64(chaveB64)
  } catch {
    throw new Error('FIN_NFE_KEY inválida: não é base64')
  }
  if (bytes.length !== 32) throw new Error('FIN_NFE_KEY inválida: precisa ter 32 bytes')
  return bytes
}

const importarChave = (chaveB64: string) =>
  crypto.subtle.importKey('raw', lerChave(chaveB64) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** AES-GCM com IV aleatório de 12 bytes; devolve base64(iv | texto cifrado + tag). */
export async function cifrar(chaveB64: string, dados: Uint8Array): Promise<string> {
  const chave = await importarChave(chaveB64)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chave, dados as BufferSource))
  const out = new Uint8Array(iv.length + ct.length)
  out.set(iv)
  out.set(ct, iv.length)
  return paraB64(out)
}

export async function decifrar(chaveB64: string, cifrado: string): Promise<Uint8Array> {
  const chave = await importarChave(chaveB64)
  const bytes = deB64(cifrado)
  const iv = bytes.slice(0, IV_BYTES)
  const ct = bytes.slice(IV_BYTES)
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, chave, ct as BufferSource))
}

// --- .pfx ------------------------------------------------------------------------------------

const soDigitos = (s: string) => s.replace(/\D/g, '')

/** CNPJ no SAN (otherName com o OID da ICP-Brasil), senão no CN `NOME:CNPJ`. */
function cnpjDoSan(cert: forge.pki.Certificate): string | null {
  const ext = cert.getExtension('subjectAltName') as { value?: string } | null
  if (!ext?.value) return null
  try {
    const seq = forge.asn1.fromDer(forge.util.createBuffer(ext.value, 'raw'))
    for (const nome of seq.value as forge.asn1.Asn1[]) {
      if (nome.tagClass !== forge.asn1.Class.CONTEXT_SPECIFIC || nome.type !== 0 || !Array.isArray(nome.value)) continue
      const [oid, explicito] = nome.value as forge.asn1.Asn1[]
      if (!oid || forge.asn1.derToOid(oid.value as string) !== OID_CNPJ_ICP) continue
      const inner = Array.isArray(explicito?.value) ? (explicito.value as forge.asn1.Asn1[])[0] : null
      const digitos = soDigitos(String(inner?.value ?? ''))
      if (digitos.length === 14) return digitos
    }
  } catch {
    // SAN ilegível: cai no CN
  }
  return null
}

function dadosDoCert(cert: forge.pki.Certificate): { cnpj: string; titular: string } | null {
  const cn = String(cert.subject.getField('CN')?.value ?? '')
  const m = /^(.*):(\d{14})$/.exec(cn.trim())
  const cnpj = cnpjDoSan(cert) ?? m?.[2] ?? null
  if (!cnpj) return null
  return { cnpj, titular: (m ? m[1] : cn).trim() }
}

export function abrirPfx(pfx: Uint8Array, senha: string): Certificado {
  const naoA1 = () => new ErroCertificado('Arquivo não é um certificado A1')
  let bin = ''
  for (const b of pfx) bin += String.fromCharCode(b)
  const abrir = (pw: string) => forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(bin), pw)
  let p12: forge.pkcs12.Pkcs12Pfx
  try {
    p12 = abrir(senha)
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (!/password|MAC|decrypt/i.test(msg)) throw naoA1()
    // pfx moderno (PBES2/AES) cifra com a senha em UTF-8; o forge usa os caracteres crus.
    const utf8 = forge.util.encodeUtf8(senha)
    try {
      if (utf8 === senha) throw e
      p12 = abrir(utf8)
    } catch {
      throw new ErroCertificado('Senha errada')
    }
  }

  const chaves = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ]
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [])
    .map((b) => b.cert)
    .filter((c): c is forge.pki.Certificate => !!c)
  const chave = chaves.find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined
  if (!chave || certs.length === 0) throw naoA1()

  // O certificado do titular é o que combina com a chave privada (o resto é cadeia).
  const cert = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.compareTo(chave.n) === 0)
  if (!cert) throw naoA1()

  const dados = dadosDoCert(cert)
  if (!dados) throw new ErroCertificado('Certificado sem CNPJ')
  return {
    ...dados,
    validoDe: cert.validity.notBefore.toISOString().slice(0, 10),
    validoAte: cert.validity.notAfter.toISOString().slice(0, 10),
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(chave),
  }
}

/** null se serve para este restaurante; senão o motivo, em português. */
export function conferirCertificado(c: Certificado, cnpjRestaurante: string, hoje: string): string | null {
  const rest = soDigitos(cnpjRestaurante)
  if (rest.length < 8) return 'Cadastre o CNPJ do restaurante antes'
  if (c.cnpj.slice(0, 8) !== rest.slice(0, 8)) return 'Certificado de outra empresa'
  if (c.validoDe > hoje) return 'Certificado ainda não é válido'
  if (c.validoAte < hoje) return 'Certificado vencido'
  return null
}
