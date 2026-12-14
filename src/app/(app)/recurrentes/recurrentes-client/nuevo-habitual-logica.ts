/**
 * Lógica pura del formulario «Nuevo habitual» (#1236).
 *
 * Sin I/O: la pantalla la usa para armar las opciones del buscador, avisar si
 * ya existe un habitual, ajustar la primera entrega y construir el cuerpo de
 * POST /api/recurrentes. El servidor sigue siendo la autoridad (409 si ya hay
 * plantilla, mínimo de 3 unidades, suficiencia de entrega al generar).
 */
import type { Cliente } from '@/components/pedido-form-unified/types'
import type { Recurrente } from './types'

type NegocioCliente = NonNullable<Cliente['negocios']>[number]

export type CanalHabitual = 'DOMICILIO' | 'PUNTO'

export interface ProductosHabitual {
  pacaAgua: number
  pacaHielo: number
  botellon: number
  bolsaAgua: number
  bolsaHielo: number
}

export const PRODUCTOS_VACIOS: ProductosHabitual = {
  pacaAgua: 0, pacaHielo: 0, botellon: 0, bolsaAgua: 0, bolsaHielo: 0,
}

export const MINIMO_UNIDADES = 3

export interface OpcionDestino {
  tipo: 'cliente' | 'negocio'
  /** id del cliente o del negocio, según `tipo`. */
  id: string
  nombre: string
  detalle: string
  cliente: Cliente
  negocio?: NegocioCliente
}

function nombreCliente(c: Cliente): string {
  return [c.nombre, c.apellido].filter(Boolean).join(' ')
}

/** Cada cliente da una fila de persona y una por cada negocio suyo. */
export function opcionesDestino(clientes: Cliente[]): OpcionDestino[] {
  return clientes.flatMap((c) => {
    const nombre = nombreCliente(c)
    const persona: OpcionDestino = {
      tipo: 'cliente',
      id: c.id,
      nombre,
      detalle: [c.telefono, c.barrio ? `Barrio ${c.barrio}` : null].filter(Boolean).join(' · '),
      cliente: c,
    }
    const negocios: OpcionDestino[] = (c.negocios ?? []).map((n) => ({
      tipo: 'negocio',
      id: n.id,
      nombre: n.nombre,
      detalle: [`Negocio de ${nombre}`, n.barrio ? `Barrio ${n.barrio}` : null].filter(Boolean).join(' · '),
      cliente: c,
      negocio: n,
    }))
    return [persona, ...negocios]
  })
}

/**
 * Habitual ya guardado para ese cliente o negocio, activo o no: el servidor
 * no deja crear un segundo (clienteId y negocioId son únicos).
 */
export function habitualExistente(recurrentes: Recurrente[], destino: OpcionDestino): Recurrente | null {
  return (
    recurrentes.find((r) => (destino.tipo === 'cliente' ? r.clienteId === destino.id : r.negocioId === destino.id)) ??
    null
  )
}

export function totalUnidades(p: ProductosHabitual): number {
  return p.pacaAgua + p.pacaHielo + p.botellon + p.bolsaAgua + p.bolsaHielo
}

/** YYYY-MM-DD de `fecha` en Bogotá. */
export function fechaBogota(fecha: Date): string {
  return fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
}

function sumarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

function esDomingo(iso: string): boolean {
  return new Date(`${iso}T12:00:00Z`).getUTCDay() === 0
}

/**
 * La generación no programa entregas en domingo (las pasa al lunes), así que
 * la primera entrega se ajusta igual y se le avisa a quien la eligió.
 */
export function ajustarPrimeraEntrega(iso: string): { fecha: string; eraDomingo: boolean } {
  return esDomingo(iso) ? { fecha: sumarDias(iso, 1), eraDomingo: true } : { fecha: iso, eraDomingo: false }
}

/** Primera entrega sugerida: mañana en Bogotá (lunes si mañana es domingo). */
export function primeraEntregaMinima(ahora: Date = new Date()): string {
  return ajustarPrimeraEntrega(sumarDias(fechaBogota(ahora), 1)).fecha
}

/**
 * #1236 (QA en navegador del 14-dic-2026): la primera entrega va desde mañana.
 * El atributo `min` del selector no basta (se puede teclear otra fecha), así
 * que guardar también lo exige. Domingo de mañana vale porque pasa al lunes.
 */
export function primeraEntregaPermitida(iso: string, ahora: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  return ajustarPrimeraEntrega(iso).fecha >= primeraEntregaMinima(ahora)
}

const conTexto = (v: unknown) => typeof v === 'string' && v.trim().length > 0
const conCoords = (c: { lat?: unknown; lng?: unknown }) =>
  c.lat != null && c.lng != null && Number(c.lat) !== 0 && Number(c.lng) !== 0

/**
 * Aviso (no bloquea): para domicilio no hay dirección escrita ni link de
 * ubicación en el negocio ni en su cliente. Si hay link se calla, porque la
 * generación puede resolverlo a coordenadas; así no hay falsos avisos.
 */
export function destinoSinDireccion(destino: OpcionDestino, canal: CanalHabitual): boolean {
  if (canal !== 'DOMICILIO') return false
  const c = destino.cliente as Cliente & { lat?: unknown; lng?: unknown }
  const n = destino.negocio
  if (n && (conTexto(n.direccion) || conTexto(n.linkUbicacion))) return false
  return !(conTexto(c.direccion) || conTexto(c.linkUbicacion) || conCoords(c))
}

export interface FormularioHabitual {
  destino: OpcionDestino
  productos: ProductosHabitual
  cadaNDias: number
  /** YYYY-MM-DD elegido (se corre al lunes si es domingo). */
  primeraEntrega: string
  canal: CanalHabitual
  horaPreferida: string
  notas: string
}

/** Cuerpo de POST /api/recurrentes. La fecha va a medianoche de Bogotá. */
export function payloadHabitual(f: FormularioHabitual) {
  const fecha = ajustarPrimeraEntrega(f.primeraEntrega).fecha
  const notas = f.notas.trim()
  return {
    ...(f.destino.tipo === 'cliente' ? { clienteId: f.destino.id } : { negocioId: f.destino.id }),
    canal: f.canal,
    cadaNDias: f.cadaNDias,
    proxGeneracion: new Date(`${fecha}T00:00:00-05:00`).toISOString(),
    ...(f.horaPreferida ? { horaPreferida: f.horaPreferida } : {}),
    productos: { ...f.productos },
    ...(notas ? { notas } : {}),
  }
}

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** «martes 16 de diciembre» para un YYYY-MM-DD. */
export function fechaLarga(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`)
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`
}

/** «21 de diciembre» para un YYYY-MM-DD. */
export function fechaCorta(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`)
  return `${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`
}
