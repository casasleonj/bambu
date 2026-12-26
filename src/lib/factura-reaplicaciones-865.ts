// #865: proyección de una conciliación ya persistida, no un nuevo cobro.
// El historial #796 original conserva los recibos físicos; el cliente recibe
// solo la asignación efectiva. No se toca caja ni se escribe en la base.
import type { FilaPago, HistorialPagos } from './factura-historial-pagos'

export interface ReaplicacionPersistida865 {
  id: string
  facturaOrigenId: string
  facturaDestinoId: string
  pagoR1Id: string
  pagoR2Id: string
  montoCentavos: number
  fechaRecepcionR2: string
  metodoR2: string
  fechaActo: string
}

type FilaCliente = { tipo: 'RECIBIDO' | 'RECONOCIDO' | 'APLICADO'; fecha: string; metodo: string; monto: number }
type Movimiento = { id: string; sentido: 'SALIDA' | 'ENTRADA'; monto: number; fecha: string; sobrePagoNumero: number | null }
type Proyeccion = {
  estado: 'CONCILIADO'
  recibos: FilaPago[]
  movimientos: Movimiento[]
  filasCliente: FilaCliente[]
  totalCorrecciones: number
  totalNeto: number
} | { estado: 'REVISAR'; motivo: 'EVIDENCIA_INCONSISTENTE' | 'TOTAL_NO_CUADRA' }

const centavos = (monto: number) => Math.round(monto * 100)
const esCentavo = (n: number) => Number.isSafeInteger(n) && n >= 0
const fechaValida = (f: string) => Number.isFinite(Date.parse(f))
const inconsistente = (): Proyeccion => ({ estado: 'REVISAR', motivo: 'EVIDENCIA_INCONSISTENTE' })

export function proyectarReaplicaciones865(
  facturaId: string, historial: HistorialPagos, eventos: readonly ReaplicacionPersistida865[],
  totalCanonicoCentavos: number,
): Proyeccion {
  const recibos = historial.pagos.map(p => ({ ...p }))
  const porId = new Map(recibos.map(p => [p.clave, p]))
  if (porId.size !== recibos.length || !esCentavo(totalCanonicoCentavos) ||
      recibos.some(p => !esCentavo(centavos(p.monto)))) return inconsistente()

  const efectivos = new Map(recibos.map(p => [p.clave, centavos(p.monto)]))
  const reconocidos = new Set<string>()
  const eventosVistos = new Set<string>(), consumidos = new Set<string>()
  const movimientos: Movimiento[] = []
  const entradas: FilaCliente[] = []
  for (const e of eventos) {
    const sale = e.facturaOrigenId === facturaId, entra = e.facturaDestinoId === facturaId
    if (sale === entra || !e.id || eventosVistos.has(e.id) || !e.pagoR1Id || !e.pagoR2Id ||
        e.pagoR1Id === e.pagoR2Id || consumidos.has(e.pagoR1Id) || consumidos.has(e.pagoR2Id) ||
        !esCentavo(e.montoCentavos) || e.montoCentavos === 0 ||
        !fechaValida(e.fechaRecepcionR2) || !fechaValida(e.fechaActo) ||
        Date.parse(e.fechaActo) < Date.parse(e.fechaRecepcionR2) || !e.metodoR2) return inconsistente()
    eventosVistos.add(e.id); consumidos.add(e.pagoR1Id); consumidos.add(e.pagoR2Id)

    const r1 = porId.get(e.pagoR1Id), r2 = porId.get(e.pagoR2Id)
    if (sale) {
      // Nunca restar por coincidencia de importe; los dos recibos deben ser los exactos.
      if (!r1 || !r2 || r1.origen !== 'PAGO' || r2.origen !== 'PAGO' ||
          r1.confirmacion !== 'CONFIRMADO' || r2.confirmacion !== 'CONFIRMADO' ||
          !fechaValida(r1.fecha) || Date.parse(r1.fecha) > Date.parse(r2.fecha) ||
          centavos(r1.monto) !== e.montoCentavos || centavos(r2.monto) < e.montoCentavos ||
          r2.metodo !== e.metodoR2 || Date.parse(r2.fecha) !== Date.parse(e.fechaRecepcionR2) ||
          historial.correcciones.some(c => c.sobrePagoNumero === r1.numero || c.sobrePagoNumero === r2.numero)) return inconsistente()
      r1.corregir = null; r2.corregir = null
      reconocidos.add(r1.clave)
      efectivos.set(r2.clave, centavos(r2.monto) - e.montoCentavos)
    } else {
      // El destino recibe una asignación, nunca otro recibo de caja.
      if (r1 || r2) return inconsistente()
      entradas.push({ tipo: 'APLICADO', fecha: e.fechaRecepcionR2, metodo: e.metodoR2, monto: e.montoCentavos / 100 })
    }
    movimientos.push({
      id: e.id, sentido: sale ? 'SALIDA' : 'ENTRADA', monto: e.montoCentavos / 100,
      fecha: e.fechaActo, sobrePagoNumero: sale ? r2?.numero ?? null : null,
    })
  }
  const filasCliente: FilaCliente[] = [
    ...recibos.flatMap(p => {
      const monto = (efectivos.get(p.clave) ?? 0) / 100
      return monto > 0 ? [{ tipo: reconocidos.has(p.clave) ? 'RECONOCIDO' as const : 'RECIBIDO' as const, fecha: p.fecha, metodo: p.metodo, monto }] : []
    }),
    ...entradas,
  ].sort((a,b) => a.fecha.localeCompare(b.fecha))
  const correcciones = centavos(historial.totalCorregido)
  const total = filasCliente.reduce((s,f) => s + centavos(f.monto), 0) - correcciones
  if (!esCentavo(correcciones) || !esCentavo(total) || total !== totalCanonicoCentavos) {
    return { estado: 'REVISAR', motivo: 'TOTAL_NO_CUADRA' }
  }
  return { estado: 'CONCILIADO', recibos, movimientos, filasCliente, totalCorrecciones: correcciones / 100, totalNeto: total / 100 }
}
