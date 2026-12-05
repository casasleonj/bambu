'use client'

import { useEffect, useReducer, useState } from 'react'
import { z } from 'zod'
import { getTodayString, parseDateParam } from '@/lib/dates'
import { formatCurrency } from '@/lib/utils'
import { formatImportePedido } from '@/lib/precio-formato'
import type { leerHistorialComisiones, leerDetalleHistorialComision } from '@/lib/nomina-historial-comisiones'

export type ListaComisiones = Awaited<ReturnType<typeof leerHistorialComisiones>>
export type JornadaComision = ListaComisiones['jornadas'][number]
export type DetalleComision = NonNullable<Awaited<ReturnType<typeof leerDetalleHistorialComision>>>
export type FiltrosComisiones = Pick<ListaComisiones['filtro'], 'desde' | 'hasta' | 'porFecha' | 'trabajadorId' | 'concepto'>
export type TrabajadorHistorial = { id: string; nombre: string; activo: boolean }

const objeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const dinero = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const resumenValido = (v: unknown) => objeto(v) && dinero(v.monto) && dinero(v.efectivo)
  && dinero(v.otrosMedios) && Number.isInteger(v.cantidadPagos) && Number.isInteger(v.sinFechaVerificada)
const pagoValido = (v: unknown) => objeto(v) && typeof v.id === 'string' && dinero(v.monto)
  && typeof v.metodo === 'string' && typeof v.registradoAt === 'string'
  && (v.fechaPagoReal === null || typeof v.fechaPagoReal === 'string')

export const leerLista = (raw: unknown): ListaComisiones => z.custom<ListaComisiones>(v => objeto(v)
  && resumenValido(v.resumen) && Number.isInteger(v.totalJornadas) && Number.isInteger(v.totalPaginas)
  && Array.isArray(v.jornadas) && v.jornadas.every(g => objeto(g) && typeof g.trabajadorId === 'string'
    && typeof g.fechaTrabajo === 'string' && typeof g.nombre === 'string' && typeof g.concepto === 'string'
    && resumenValido(g.subtotalFiltro) && (g.totalJornada === null || resumenValido(g.totalJornada))
    && Array.isArray(g.pagos) && g.pagos.every(pagoValido)), 'Respuesta de historial inválida').parse(raw)

export const leerDetalle = (raw: unknown): DetalleComision => {
  if (!objeto(raw)) throw new Error('Respuesta de detalle inválida')
  return z.custom<DetalleComision>(v => objeto(v) && typeof v.trabajadorId === 'string'
    && typeof v.fechaTrabajo === 'string' && typeof v.concepto === 'string'
    && resumenValido(v.totalJornada) && Array.isArray(v.pagos) && v.pagos.every(pagoValido)
    && Array.isArray(v.evidenciasAlRegistrar) && Array.isArray(v.referencias) && Array.isArray(v.correcciones)
    && ('trabajo' in v), 'Respuesta de detalle inválida').parse(raw.detalle)
}
export const leerTrabajadores = (raw: unknown): TrabajadorHistorial[] => z.object({ trabajadores: z.array(
  z.object({ id: z.string(), nombre: z.string(), activo: z.boolean() }),
) }).parse(raw).trabajadores

export function importeComision(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'No verificable'
  // Presentación del importe ya registrado, sin redondeo a centenas ni cambio del formato global.
  return Number.isInteger(v) ? formatCurrency(v) : formatImportePedido(v)
}
export function instanteComision(v: string): string {
  const fecha = new Date(v)
  return Number.isFinite(fecha.getTime()) ? new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit',
  }).format(fecha) : 'No verificable'
}
export const conceptoComision = (v: string) => v === 'REPARTO' ? 'Reparto' : v === 'PRODUCCION' ? 'Producción' : v
const medios: Record<string, string> = { EFECTIVO: 'Efectivo', NEQUI: 'Nequi', DAVIPLATA: 'Daviplata',
  TRANSFERENCIA: 'Transferencia', TARJETA: 'Tarjeta' }
export const medioComision = (v: string): string => medios[v] ?? v

export function filtrosIniciales(): FiltrosComisiones {
  const hoy = getTodayString()
  if (typeof window === 'undefined') return { desde: hoy, hasta: hoy, porFecha: 'TRABAJO' }
  const p = new URL(window.location.href).searchParams
  return { desde: p.get('comisionesDesde') ?? hoy, hasta: p.get('comisionesHasta') ?? hoy,
    porFecha: p.get('comisionesPorFecha') === 'PAGO' ? 'PAGO' : 'TRABAJO',
    trabajadorId: p.get('comisionesTrabajador') || undefined, concepto: p.get('comisionesConcepto') || undefined }
}
export function errorRango(f: FiltrosComisiones): string | null {
  if (!f.desde || !f.hasta || parseDateParam(f.desde, '') !== f.desde || parseDateParam(f.hasta, '') !== f.hasta) return 'Selecciona dos fechas válidas.'
  if (f.hasta < f.desde) return 'La fecha Desde debe ser anterior o igual a Hasta.'
  if ((new Date(f.hasta).getTime() - new Date(f.desde).getTime()) / 86_400_000 >= 93) return 'Reduce el rango: selecciona hasta 93 días.'
  return null
}
export function guardarFiltro(f: FiltrosComisiones, pagina: number) {
  const url = new URL(window.location.href)
  const valores = { comisionesDesde: f.desde, comisionesHasta: f.hasta, comisionesPorFecha: f.porFecha,
    comisionesTrabajador: f.trabajadorId, comisionesConcepto: f.concepto, comisionesPagina: String(pagina) }
  for (const [k, v] of Object.entries(valores)) { if (v) url.searchParams.set(k, v); else url.searchParams.delete(k) }
  // Serwist reenvía este argumento por postMessage: un URL nativo no es clonable.
  window.history.replaceState(window.history.state, '', url.toString())
}
export const consultaHistorial = (f: FiltrosComisiones, pagina: number) => {
  const p = new URLSearchParams({ desde: f.desde, hasta: f.hasta, porFecha: f.porFecha, pagina: String(pagina), tamano: '20' })
  if (f.trabajadorId) p.set('trabajadorId', f.trabajadorId)
  if (f.concepto) p.set('concepto', f.concepto)
  return `/api/nomina/comisiones?${p}`
}

type Lectura<T> = { estado: 'carga' } | { estado: 'error'; mensaje: string } | { estado: 'datos'; datos: T }

/** Una lectura por contexto; la cancelación también se respalda con identidad para respuestas tardías. */
export function useLecturaComisiones<T>(url: string | null, interpretar: (raw: unknown) => T) {
  const [intento, reintentar] = useReducer((n: number) => n + 1, 0)
  const clave = `${url ?? ''}:${intento}`
  const [resultado, setResultado] = useState<{ clave: string; valor: Lectura<T> } | null>(null)
  useEffect(() => {
    if (!url) return
    const controlador = new AbortController()
    let vigente = true
    async function consultar() {
      try {
        const res = await fetch(url!, { signal: controlador.signal, cache: 'no-store' })
        const raw: unknown = await res.json()
        if (!res.ok) {
          const mensaje = objeto(raw) && objeto(raw.error) && typeof raw.error.message === 'string' ? raw.error.message : 'No se pudo consultar. Intenta de nuevo.'
          throw new Error(mensaje)
        }
        const datos = interpretar(raw)
        if (vigente) setResultado({ clave, valor: { estado: 'datos', datos } })
      } catch (e) {
        if (vigente) setResultado({ clave, valor: { estado: 'error', mensaje: e instanceof z.ZodError || e instanceof SyntaxError
          ? 'La respuesta está incompleta o no es válida. Vuelve a consultar.'
          : e instanceof Error ? e.message : 'No se pudo consultar. Intenta de nuevo.' } })
      }
    }
    void consultar()
    return () => { vigente = false; controlador.abort() }
  }, [url, clave, interpretar])
  const lectura: Lectura<T> = resultado?.clave === clave ? resultado.valor : { estado: 'carga' }
  return { ...lectura, reintentar }
}
