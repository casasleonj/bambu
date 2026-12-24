import { z } from 'zod'

/** #865, fase C (lectura): una aplicación registrada no prueba a quién pertenece una deuda.
 * No reconstruye con importes/fechas coincidentes ni vuelve a correr FIFO sobre saldos de hoy. */
const importe = z.number().nonnegative().max(99_999_999.99)
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.000001)
const id = z.string().min(1).max(160)
const auditoria = z.object({
  operacion: z.literal('COBRO_FIADO_V2'),
  huella: z.string().min(1),
  origen: z.enum(['ENTREGA_OFICINA', 'ENTREGA_RUTA', 'CIERRE_EMBARQUE']).optional(),
  pedidoEntregadoId: id.optional(),
  recibidoPorId: id.nullish(),
  resultado: z.object({
    clienteId: id,
    referencia: z.unknown().optional(),
    montoRecibido: importe,
    montoAplicado: importe,
    montoSobrante: importe,
    pagosAplicados: z.array(z.object({ pedidoId: id, montoAplicado: importe, numero: z.number().int().positive() })).max(200),
  }),
})
const centavos = (n: number) => Math.round(n * 100)

export interface AuditoriaFifo865 {
  id: string
  datos: string
  fecha: Date
}
export interface PedidoFifo865 {
  id: string
  numero: number
  negocioId: string | null
}

export type EvidenciaFifo865 =
  | { estado: 'POR_CONCILIAR'; auditoriaId: string; registradoAt: string; motivo: 'REGISTRO_INCONSISTENTE' | 'SIN_PEDIDO_ORIGEN' | 'PEDIDO_NO_VERIFICABLE' | 'ENTRE_GRUPOS' }
  | { estado: 'TRAZA_REGISTRADA'; auditoriaId: string; registradoAt: string; origen: NonNullable<z.infer<typeof auditoria>['origen']>;
      pedidoOrigen: PedidoFifo865; recibidoPorId: string | null; montoRecibidoCentavos: number; referenciaBatch?: string;
      aplicaciones: Array<{ pedido: PedidoFifo865; montoCentavos: number; esOtroPedido: boolean }> }

export type VinculoPagoFifo865 =
  | { estado: 'ACREDITADO'; auditoriaId: string; pagoId: string; evidenciaRef: string }
  | { estado: 'NO_ACREDITADO' }

function leer(datos: string) {
  try {
    const entrada: unknown = JSON.parse(datos)
    return auditoria.safeParse(entrada)
  } catch {
    return null
  }
}

/** Filtro negativo para candidatos: el parser es el mismo de la acreditación.
 * Encontrar el pedido en la auditoría no demuestra un nexo ni autoriza el acto. */
export function pedidoOrigenEnAuditoria865(datos: string): string | undefined {
  const lectura = leer(datos)
  return lectura?.success ? lectura.data.pedidoEntregadoId : undefined
}

/** Extraer referencias no otorga acceso: el adaptador restringe los pedidos al mismo titular. */
export function pedidosEnAuditorias865(filas: readonly AuditoriaFifo865[], clienteId: string): string[] {
  const pedidos = new Set<string>()
  for (const fila of filas) {
    const a = leer(fila.datos)
    if (!a?.success || !a.data.pedidoEntregadoId || a.data.resultado.clienteId !== clienteId) continue
    pedidos.add(a.data.pedidoEntregadoId)
    for (const p of a.data.resultado.pagosAplicados) pedidos.add(p.pedidoId)
  }
  return [...pedidos]
}

export function reconstruirEvidenciaFifo865(
  filas: readonly AuditoriaFifo865[], clienteId: string, pedidos: readonly PedidoFifo865[],
): EvidenciaFifo865[] {
  const porId = new Map(pedidos.map((p) => [p.id, p]))
  return filas.map((fila) => {
    const meta = { auditoriaId: fila.id, registradoAt: fila.fecha.toISOString() }
    const pendiente = (motivo: Extract<EvidenciaFifo865, { estado: 'POR_CONCILIAR' }>['motivo']): EvidenciaFifo865 =>
      ({ ...meta, estado: 'POR_CONCILIAR', motivo })
    const lectura = leer(fila.datos)
    if (!lectura?.success || lectura.data.resultado.clienteId !== clienteId) return pendiente('REGISTRO_INCONSISTENTE')
    const { origen, pedidoEntregadoId, resultado, recibidoPorId } = lectura.data
    const recibidos = centavos(resultado.montoRecibido)
    const aplicado = centavos(resultado.montoAplicado)
    const sobrante = centavos(resultado.montoSobrante)
    const aplicaciones = resultado.pagosAplicados
    const suma = aplicaciones.reduce((total, p) => total + centavos(p.montoAplicado), 0)
    if (recibidos <= 0 || recibidos !== aplicado + sobrante || aplicado !== suma ||
        new Set(aplicaciones.map((p) => p.pedidoId)).size !== aplicaciones.length ||
        aplicaciones.some((p) => centavos(p.montoAplicado) <= 0)) return pendiente('REGISTRO_INCONSISTENTE')
    if (!origen || !pedidoEntregadoId) return pendiente('SIN_PEDIDO_ORIGEN')
    const pedidoOrigen = porId.get(pedidoEntregadoId)
    if (!pedidoOrigen) return pendiente('PEDIDO_NO_VERIFICABLE')
    const destino = []
    for (const a of aplicaciones) {
      const pedido = porId.get(a.pedidoId)
      if (!pedido || pedido.numero !== a.numero) return pendiente('PEDIDO_NO_VERIFICABLE')
      // Un cruce histórico puede existir. No usar esas aplicaciones para sustentar una atribución.
      if (pedido.negocioId !== pedidoOrigen.negocioId) return pendiente('ENTRE_GRUPOS')
      destino.push({ pedido, montoCentavos: centavos(a.montoAplicado), esOtroPedido: pedido.id !== pedidoOrigen.id })
    }
    const referencia = id.safeParse(resultado.referencia)
    return {
      ...meta, estado: 'TRAZA_REGISTRADA', origen, pedidoOrigen, recibidoPorId: recibidoPorId ?? null,
      montoRecibidoCentavos: recibidos, aplicaciones: destino,
      ...(referencia.success ? { referenciaBatch: referencia.data } : {}),
    }
  })
}
