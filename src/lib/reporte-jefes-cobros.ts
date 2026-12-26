// #1183: solo evidencia guardada en el cierre. No reconstruye cobros históricos.
import type { DetallePagoReporte } from './cierre-desglose-cobros'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {}
export const centavosReporte = (v: unknown): number | null => {
  if (typeof v !== 'number' && typeof v !== 'string') return null
  if (typeof v === 'string' && !v.trim()) return null
  const n = Math.round(Number(v) * 100)
  return Number.isSafeInteger(n) ? n : null
}

export function leerCobrosReporte(raw: unknown) {
  const d = obj(raw)
  if (!Array.isArray(d.detallePagosReporte)) return null
  const filas: DetallePagoReporte[] = []
  const origenes = ['ENTREGA', 'CARTERA', 'ANTICIPO'] as const
  const metodos = ['EFECTIVO', 'NEQUI', 'TRANSFERENCIA', 'DAVIPLATA']
  const claves = new Set<string>()
  const identidadPorPago = new Map<string, string>()
  for (const rawFila of d.detallePagosReporte) {
    const f = obj(rawFila)
    const monto = centavosReporte(f.monto)
    if (typeof f.id !== 'string' || !f.id || typeof f.cliente !== 'string' ||
        typeof f.fecha !== 'string' || !Number.isFinite(Date.parse(f.fecha)) ||
        !origenes.includes(f.origen as typeof origenes[number]) ||
        !metodos.includes(String(f.metodo)) || monto === null ||
        (f.confirmacion !== null && typeof f.confirmacion !== 'string') ||
        (f.pedidoNumero !== null && !Number.isSafeInteger(f.pedidoNumero)) ||
        typeof f.aproximado !== 'boolean') return null
    const clave = f.id + ':' + f.origen
    if (claves.has(clave)) return null
    claves.add(clave)
    const identidad = JSON.stringify([f.cliente, f.fecha, f.pedidoNumero, f.metodo, f.confirmacion])
    const previa = identidadPorPago.get(f.id)
    if (previa !== undefined && previa !== identidad) return null
    identidadPorPago.set(f.id, identidad)
    filas.push({ ...f, monto: monto / 100 } as unknown as DetallePagoReporte)
  }
  const suma = (fs: DetallePagoReporte[]) => fs.reduce((s, f) => s + Math.round(f.monto * 100), 0)
  const parte = (origen: DetallePagoReporte['origen']) => filas.filter(f => f.origen === origen)
  // Evita declarar completa una evidencia parcial, aunque algunas cifras coincidan.
  for (const [origen, clave] of [['ENTREGA', 'ventasHoy'], ['CARTERA', 'fiadosAnteriores'], ['ANTICIPO', 'anticipos']] as const) {
    const p = obj(d[clave]), fs = parte(origen)
    if (suma(fs.filter(f => f.metodo === 'EFECTIVO')) !== centavosReporte(p.efectivo) ||
        suma(fs.filter(f => f.metodo !== 'EFECTIVO')) !== centavosReporte(p.digital) ||
        suma(fs) !== centavosReporte(p.total)) return null
  }
  const confirmados = filas.filter(f => f.confirmacion === 'CONFIRMADO')
  const pendientes = filas.filter(f => f.confirmacion !== 'CONFIRMADO')
  const efectivo = suma(confirmados.filter(f => f.metodo === 'EFECTIVO'))
  const digital = suma(confirmados.filter(f => f.metodo !== 'EFECTIVO'))
  return {
    filas, efectivo, digital, confirmado: efectivo + digital,
    pendienteDigital: suma(pendientes.filter(f => f.metodo !== 'EFECTIVO')),
    pendienteEfectivo: suma(pendientes.filter(f => f.metodo === 'EFECTIVO')),
    entregaConfirmada: suma(confirmados.filter(f => f.origen === 'ENTREGA')),
    entregaPendiente: suma(pendientes.filter(f => f.origen === 'ENTREGA')),
    cartera: suma(parte('CARTERA')),
    aproximado: filas.some(f => f.aproximado),
    bruto: suma(filas),
  }
}
