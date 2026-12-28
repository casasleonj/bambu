import { gastoRestaCaja as esCaja, medioGastoDeclarado } from './gastos-medios'
import { createHash } from 'node:crypto'

type Importe = unknown
const centavos = (valor: Importe) => Math.round(Number(valor ?? 0) * 100)
type Hecho = readonly (string | number | null)[]
type Fecha = Date | string | null
export function cambiosMonetariosGastos(historial: readonly { id: string; datos: string }[]): string[] {
  return historial.flatMap(h => {
    try {
      const { antes, despues } = JSON.parse(h.datos) as { antes?: { monto?: number; metodoPago?: string | null; fueraDeCaja?: boolean }; despues?: { monto?: number; metodoPago?: string | null; fueraDeCaja?: boolean } }
      if (!antes || !despues) return []
      // Los registros de aclaración del medio pueden omitir el importe;
      // en ese caso el medio es suficiente evidencia de reclasificación.
      const medioAntes = medioGastoDeclarado(antes.metodoPago, antes.fueraDeCaja), medioDespues = medioGastoDeclarado(despues.metodoPago, despues.fueraDeCaja)
      const a = esCaja(medioAntes), b = esCaja(medioDespues)
      const montoCambio = antes.monto !== undefined && despues.monto !== undefined && centavos(antes.monto) !== centavos(despues.monto)
      return (a || b) && (a !== b || medioAntes !== medioDespues || montoCambio) ? [h.id] : []
    } catch { return [] }
  })
}
const iso = (f: Fecha) => f instanceof Date ? f.toISOString() : f

/**
 * #1029: la huella de un conteo representa sus hechos monetarios, no solo su
 * saldo neto. Se construye leyendo las mismas fuentes ya conciliadas del día.
 * Excluye datos personales, medios digitales, pendientes, texto y el orden de
 * lectura. Nunca deduce que el dinero esté físicamente en poder de la oficina.
 */
export function huellaEfectivoCierre(d: {
  fecha: string
  base: { valor: number; actualizadaAt: Fecha } | null
  pagos: readonly { id: string; metodo: string; monto: Importe; recibidoPorId: string | null; createdAt: Fecha }[]
  abonos: readonly { abonoId: string; metodo: string; monto: Importe; fecha: string; corregido: Importe }[]
  correcciones: readonly { numero: string; metodo?: string; monto: Importe; fecha: string }[]
  abonosDeuda: readonly { id: string; metodo: string; monto: Importe; fecha: string }[]
  gastos: readonly { id: string; metodoPago?: string | null; fueraDeCaja?: boolean; monto: Importe; fecha: Fecha; revisionAjuste?: number }[]
  cambiosGastos?: readonly string[]
  comisiones: readonly { id: string; metodo: string; monto: Importe; descuentoDeuda: Importe; entregado?: number; registradoAt: string; fechaPagoReal: string | null; correccion?: { at: string } | null }[]
}): string {
  const hechos: Hecho[] = [
    ...d.pagos.filter(p => p.metodo === 'EFECTIVO' && centavos(p.monto) !== 0)
      .map(p => ['pago', p.id, centavos(p.monto), p.recibidoPorId, iso(p.createdAt)] as const),
    ...d.abonos.filter(p => p.metodo === 'EFECTIVO' && centavos(p.monto) !== 0)
      .map(p => ['abono', p.abonoId, centavos(p.monto), iso(p.fecha)] as const),
    ...d.correcciones.filter(p => p.metodo === 'EFECTIVO' && centavos(p.monto) !== 0)
      .map(p => ['correccion', p.numero, centavos(p.monto), iso(p.fecha)] as const),
    ...d.abonosDeuda.filter(p => p.metodo === 'EFECTIVO' && centavos(p.monto) !== 0)
      .map(p => ['abonoDeuda', p.id, centavos(p.monto), iso(p.fecha)] as const),
    ...d.gastos.filter(p => esCaja(p.metodoPago, p.fueraDeCaja) && centavos(p.monto) !== 0)
      .map(p => ['gasto', p.id, centavos(p.monto), p.metodoPago ?? null, iso(p.fecha), p.revisionAjuste ?? 0] as const),
    ...(d.cambiosGastos ?? []).map(id => ['gasto-historial', id] as const),
    ...d.comisiones.filter(p => p.metodo === 'EFECTIVO' && centavos(p.entregado ?? Number(p.monto) - Number(p.descuentoDeuda)) !== 0)
      .map(p => ['comision', p.id, centavos(p.entregado ?? Number(p.monto) - Number(p.descuentoDeuda)), p.fechaPagoReal, p.registradoAt, p.correccion?.at ?? null] as const),
  ]
  const base = d.base ? [centavos(d.base.valor), iso(d.base.actualizadaAt)] : null
  return createHash('sha256').update(JSON.stringify([1, d.fecha, base, hechos.map(h => JSON.stringify(h)).sort()])).digest('hex')
}
