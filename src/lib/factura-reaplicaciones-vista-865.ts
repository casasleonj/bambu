import type { HistorialPagos } from './factura-historial-pagos'
import type { leerReaplicacionesFactura865 } from './factura-reaplicaciones-865-db'

type Lectura = Awaited<ReturnType<typeof leerReaplicacionesFactura865>>
type Audiencia = 'ADMIN' | 'CONTADOR' | 'ASISTENTE' | 'DOCUMENTO_CLIENTE'

/** Frontera de presentación interna, todavía sin conexión a rutas ni UI.
 * La audiencia debe derivarse de autenticación/permiso en servidor, nunca del body.
 * El documento y la consulta restringida nunca reciben IDs de recibos consumidos,
 * movimientos a otras facturas, motivos ni responsables, ni una lista que no cuadra.
 */
export function proyectarVistaConciliada865(lectura: Lectura, historial: HistorialPagos, audiencia: Audiencia) {
  if (audiencia !== 'ADMIN' && audiencia !== 'CONTADOR' && audiencia !== 'ASISTENTE' && audiencia !== 'DOCUMENTO_CLIENTE')
    return { estado: 'SIN_ACCESO' } as const
  if (lectura.estado === 'NO_APLICA') return { estado: 'NO_APLICA' } as const
  if (lectura.estado === 'REVISAR') return { estado: 'REVISAR' } as const

  const efectivo = {
    filas: lectura.filasCliente.map(({ fecha, metodo, monto }) => ({ fecha, metodo, monto })),
    totalCorrecciones: lectura.totalCorrecciones,
    totalNeto: lectura.totalNeto,
  }
  if (audiencia === 'ADMIN' || audiencia === 'CONTADOR') return {
    estado: 'CONCILIADO' as const, efectivo,
    interno: { recibos: lectura.recibos, movimientos: lectura.movimientos, correcciones: historial.correcciones },
  }
  return { estado: 'CONCILIADO' as const, efectivo }
}
