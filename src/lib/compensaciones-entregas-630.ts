/** #630 F1-B2: hechos compensatorios separados de las entregas de pedido.
 * No netear, reabrir cierres, ni inferir una devolución del cliente por un
 * retorno de custodia, una nota de crédito o una sustitución. */
export interface MovimientoCompensatorio630 {
  id: string
  embarqueId: string
  tipo: string
  producto: string
  cantidad: number
  origen: string | null
  destino: string | null
  createdAt: Date
  _count: { retornos: number; sustitucionRecepcion: number; sustitucionEntrega: number }
}
export interface Retorno630 {
  id: string
  pedidoId: string | null
  embarqueId: string
  producto: string
  cantidad: number
  movimiento: MovimientoCompensatorio630 | null
  createdAt: Date
}
export interface Sustitucion630 {
  id: string
  pedidoId: string | null
  embarqueId: string
  movimientoRecepcion: MovimientoCompensatorio630
  movimientoEntrega: MovimientoCompensatorio630
  createdAt: Date
}
const positivo = (n: number) => Number.isSafeInteger(n) && n > 0
const productos = new Set(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO'])
const fecha = (d: Date) => Number.isFinite(+d) ? d.toISOString() : null
const valido = (m: MovimientoCompensatorio630, embarqueId: string) =>
  m.embarqueId === embarqueId && positivo(m.cantidad) && productos.has(m.producto) && fecha(m.createdAt) !== null
const referencias = (m: MovimientoCompensatorio630) =>
  m._count.retornos + m._count.sustitucionRecepcion + m._count.sustitucionEntrega
function resumir(m: MovimientoCompensatorio630) {
  return { id: m.id, embarqueId: m.embarqueId, producto: m.producto, cantidad: m.cantidad,
    tipo: m.tipo, origen: m.origen, destino: m.destino, fechaRegistro: fecha(m.createdAt),
    referencias: { ...m._count } }
}

/** Vinculación al pedido no equivale a vinculación causal a una entrega concreta.
 * No se suman cantidades compensatorias al ledger de cumplimiento del pedido.
 * El ID de movimiento es la identidad física; una fila Retorno/Sustitucion
 * es una relación de negocio, no otro movimiento. */
export function adaptarCompensaciones630(retornos: readonly Retorno630[], sustituciones: readonly Sustitucion630[]) {
  const incidencias: { pedidoId: string | null; codigo: string; fuentes: string[] }[] = []
  const informar = (pedidoId: string | null, codigo: string, fuentes: string[]) =>
    incidencias.push({ pedidoId, codigo, fuentes: [...new Set(fuentes)].sort() })
  const cambios = [...sustituciones].sort((a, b) => a.id.localeCompare(b.id)).map(s => {
    const r = s.movimientoRecepcion, e = s.movimientoEntrega
    const coherente = !!s.pedidoId && fecha(s.createdAt) !== null && r.id !== e.id &&
      valido(r, s.embarqueId) && valido(e, s.embarqueId) &&
      r.tipo === 'RETORNO' && r.origen === 'VEHICULO' && r.destino === 'INSPECCION' &&
      e.tipo === 'ENTREGA' && e.origen === 'VEHICULO' && e.destino === 'CLIENTE' &&
      r.producto === e.producto && r.cantidad === e.cantidad &&
      referencias(r) === 1 && r._count.sustitucionRecepcion === 1 &&
      referencias(e) === 1 && e._count.sustitucionEntrega === 1
    if (!coherente) informar(s.pedidoId, 'SUSTITUCION_VINCULO_O_MOVIMIENTOS_NO_CONCILIADOS', [s.id, r.id, e.id])
    return { id: s.id, pedidoId: s.pedidoId, fechaRegistro: fecha(s.createdAt),
      estado: coherente ? 'PAR_FISICO_VINCULADO' as const : 'REVISAR' as const,
      recepcion: resumir(r), reemplazo: resumir(e),
      entregaOriginalId: null, efectoSobreCumplimiento: 'NO_CERTIFICADO' as const }
  })
  const devoluciones = [...retornos].sort((a, b) => a.id.localeCompare(b.id)).map(r => {
    const m = r.movimiento
    const coherente = !!r.pedidoId && fecha(r.createdAt) !== null && !!m && valido(m, r.embarqueId) &&
      m.tipo === 'RETORNO' && m.producto === r.producto && m.cantidad === r.cantidad &&
      m.destino === 'INSPECCION' && (m.origen === 'VEHICULO' || m.origen === 'CLIENTE') &&
      referencias(m) === 1 && m._count.retornos === 1
    if (!coherente) informar(r.pedidoId, 'RETORNO_VINCULO_O_MOVIMIENTO_NO_CONCILIADO', [r.id, ...(m ? [m.id] : [])])
    return { id: r.id, pedidoId: r.pedidoId, producto: r.producto, cantidadDeclarada: r.cantidad,
      fechaRegistro: fecha(r.createdAt), movimiento: m ? resumir(m) : null,
      estado: !coherente ? 'REVISAR' as const : m!.origen === 'CLIENTE'
        ? 'RETORNO_DESDE_CLIENTE_SIN_ENTREGA_ORIGINAL' as const : 'RETORNO_CUSTODIA_VEHICULO' as const,
      entregaOriginalId: null, efectoSobreCumplimiento: 'NO_CERTIFICADO' as const }
  })
  return { cambios, devoluciones, incidencias, modo: 'EVIDENCIA_SEPARADA_NO_NETEAR' as const }
}
