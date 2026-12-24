import { createHash } from 'node:crypto'
import { z } from 'zod'

import { MAX_SOPORTE_865 } from "./fiado-conciliacion-limites-865"
export { MAX_SOPORTE_865 } from "./fiado-conciliacion-limites-865"
const documento = z.object({
  referencia: z.string().trim().min(1).max(160),
  base64: z.string().min(4).max(Math.ceil(MAX_SOPORTE_865 / 3) * 4),
}).strict()

export const evidenciaConciliacionSchema865 = z.object({
  facturaDestinoId: z.string().trim().min(1).max(160),
  pagoR2Id: z.string().trim().min(1).max(160),
  receptorR1Id: z.string().trim().min(1).max(160),
  fechaR1: z.string().datetime({ offset: true }),
  metodoR1: z.enum(['EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA']),
  montoR1Centavos: z.number().int().positive().max(9_999_999_999),
  reciboR1: documento,
  cajaR1: documento,
  intencionR2: documento,
  // Una sola atestación del ADMIN; expresa la revisión humana, no una
  // verificación de autenticidad automatizada ni una autorización de cargos.
  revisionAdministrativa: z.literal(true),
}).strict()

export type EvidenciaConciliacion865 = z.infer<typeof evidenciaConciliacionSchema865>
export type TipoSoporte865 = 'RECIBO_R1' | 'CAJA_R1' | 'INTENCION_R2'
export type Soporte865 = {
  tipo: TipoSoporte865
  sha256: string
  mime: 'image/png' | 'image/jpeg' | 'application/pdf'
  contenido: Uint8Array<ArrayBuffer>
  referencia: string
}

const sha = (contenido: Uint8Array | string) => createHash('sha256').update(contenido).digest('hex')
const invalidar = () => new Error('CONCILIACION_865_SOPORTE_INVALIDO')

function construirSoporte(tipo: TipoSoporte865, archivo: z.infer<typeof documento>): Soporte865 {
  const buffer = Buffer.from(archivo.base64, 'base64')
  if (!buffer.length || buffer.length > MAX_SOPORTE_865 || buffer.toString('base64') !== archivo.base64) throw invalidar()
  // Identificación del formato, no certificación del documento. Los bytes
  // se entregan solo como descarga privada, nunca HTML o SVG ejecutable.
  const mime = buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png'
    : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff ? 'image/jpeg'
    : buffer.subarray(0, 5).toString('ascii') === '%PDF-' ? 'application/pdf' : null
  if (!mime) throw invalidar()
  return { tipo, referencia: archivo.referencia, sha256: sha(buffer), mime, contenido: new Uint8Array(buffer) }
}

export function prepararSoportes865(entrada: EvidenciaConciliacion865) {
  const soportes = [
    construirSoporte('RECIBO_R1', entrada.reciboR1),
    construirSoporte('CAJA_R1', entrada.cajaR1),
    construirSoporte('INTENCION_R2', entrada.intencionR2),
  ]
  // Un mismo archivo no prueba los tres hechos independientes.
  if (new Set(soportes.map(s => s.sha256)).size !== soportes.length) throw invalidar()
  return soportes
}

/** El emisor/receptor y número declarado identifican el original, no el
 * importe coincidente. El hash de bytes cubre reenvíos idénticos; cambios de
 * fotografía necesitan revisión humana de la referencia original. */
export function claveReciboHistorico865(receptorId: string, referencia: string) {
  return 'recibo865:' + sha(JSON.stringify([receptorId, referencia.normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase()]))
}

export function referenciaSoportes865(soportes: Soporte865[]) {
  const porTipo = new Map(soportes.map(s => [s.tipo, s]))
  const r1 = porTipo.get('RECIBO_R1'), caja = porTipo.get('CAJA_R1'), r2 = porTipo.get('INTENCION_R2')
  if (!r1 || !caja || !r2 || soportes.length !== 3 ||
      new Set(soportes.map(s => s.sha256)).size !== 3 ||
      soportes.some(s => s.sha256 !== sha(s.contenido) || s.contenido.byteLength < 1 || s.contenido.byteLength > MAX_SOPORTE_865 ||
        !s.referencia.trim() || s.referencia.length > 160)) throw invalidar()
  return { r1: `sha256:${r1.sha256};caja:${caja.sha256}`, r2: `sha256:${r2.sha256}` }
}
