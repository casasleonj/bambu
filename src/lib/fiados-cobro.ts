import { z } from 'zod'

export const metodoFiadoSchema = z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'])
export const importeFiadoSchema = z.coerce.number().positive().max(99999999.99)
  .refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.000001, 'Usa hasta dos decimales')
export type MetodoFiado = z.infer<typeof metodoFiadoSchema>
export interface LineaCobroFiado { metodo: MetodoFiado; monto: number }
export interface DeudaFiado {
  id: string; numero: number; fecha: string; total: number; totalPagado: number; saldo: number
  exigible?: number; estadoEntrega?: string
  factura: { id: string; numero: string } | null
  /** #597: solo se informan al cobrar UN pedido (para decidir si se cobra ahí o en Fiados). */
  entregadoAt?: string | null; promesaPagoFecha?: string | null
}
export interface AplicacionFiado {
  pedidoId: string; numero: number; facturaId?: string; facturaNumero?: string
  montoAplicado: number; saldoRestante: number; abonoCreado?: boolean
}
export interface ResultadoCobroFiado {
  referencia: string | null
  clienteId: string
  clienteNombre: string
  registradoAt: string
  recepcion?: { quien: 'OFICINA' | 'REPARTIDOR'; nombre: string; fecha: string }
  /** #1039: grupo cobrado (un negocio, o sin negocio). Ausente: cobro por titular. */
  grupo?: { negocioId: string | null; nombre: string | null }
  pagosAplicados: AplicacionFiado[]
  montoRecibido: number
  montoAplicado: number
  montoSobrante: number
  saldoFavorAcreditado: number
  medios: Array<LineaCobroFiado & { montoAplicado: number; saldoFavor: number; confirmacion: 'REPORTADO' | 'CONFIRMADO' | null }>
  deduped?: boolean
}
export interface PreparacionCobroFiado {
  clienteId: string; clienteNombre: string; version: string; deudaTotal: number
  pedidos: DeudaFiado[]; metodosPorConfirmar: string[]
  /** #597: al cobrar UN pedido, otras deudas del cliente que el reparto por antigüedad pagaría ANTES. */
  deudaAnterior?: { cantidad: number; masAntiguaNumero: number }
  /** #1039: grupo de deuda al que se limita el cobro (un negocio, o lo pedido sin negocio). Ausente: todo el titular. */
  grupo?: { negocioId: string | null; nombre: string | null }
  /** #1039: deuda exigible del mismo titular en sus otros grupos; este cobro no la toca. */
  deudaOtrosGrupos?: number
}

/**
 * #1039: grupo de deuda. Cada negocio, y lo que la persona pide sin negocio, responde por su propia deuda aunque el
 * titular sea el mismo. `negocioId: null` es el grupo «sin negocio».
 */
export interface GrupoDeuda { negocioId: string | null }
/** Valor del parámetro de consulta que nombra el grupo «sin negocio» (un id de negocio nunca lo toma). */
export const SIN_NEGOCIO = 'sin-negocio'
export const parametroGrupo = (negocioId: string | null | undefined): string => negocioId ?? SIN_NEGOCIO
export const grupoDesdeParametro = (valor: string | null | undefined): GrupoDeuda | undefined =>
  valor == null || valor === '' ? undefined : { negocioId: valor === SIN_NEGOCIO ? null : valor }
export const claveGrupoDeuda = (clienteId: string, negocioId: string | null | undefined): string => `${clienteId}::${negocioId ?? ''}`

/** El cálculo compartido usa centavos; el servidor vuelve a leer bajo CARTERA. */
export function repartirCobroFiado(pedidos: DeudaFiado[], monto: number) {
  let resto = Math.round(monto * 100)
  const aplicaciones: AplicacionFiado[] = []
  for (const pedido of [...pedidos].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.numero - b.numero)) {
    if (resto <= 0) break
    const aplicar = Math.min(resto, Math.round((pedido.exigible ?? pedido.saldo) * 100))
    if (aplicar <= 0) continue
    aplicaciones.push({ pedidoId: pedido.id, numero: pedido.numero,
      facturaId: pedido.factura?.id, facturaNumero: pedido.factura?.numero,
      montoAplicado: aplicar / 100, saldoRestante: (Math.round(pedido.saldo * 100) - aplicar) / 100 })
    resto -= aplicar
  }
  return { aplicaciones, sobrante: resto / 100 }
}

/**
 * #1203: deudas del cliente para el cobro de una entrega de la oficina, separadas por su lugar en el orden del
 * reparto (fecha, número) respecto del pedido que se entrega. Sin otras deudas, el cobro va al pedido como siempre.
 */
export interface PreparacionCobroEntrega {
  clienteId: string
  pedidoId: string
  clienteNombre: string
  /** Falso si la función está apagada: la pantalla y el servidor siguen el camino anterior. */
  activo: boolean
  anteriores: DeudaFiado[]
  posteriores: DeudaFiado[]
  metodosPorConfirmar: string[]
}

export interface RepartoCobroEntrega {
  anteriores: AplicacionFiado[]
  /** Lo que paga el pedido que se entrega (nunca más que su saldo). */
  alPedido: number
  posteriores: AplicacionFiado[]
  /** Lo que sobra tras pagar todo: saldo a favor del cliente. */
  sobrante: number
}

/** Mismo orden que aplica el servidor: deudas anteriores, el pedido que se entrega (hasta su saldo), deudas posteriores. */
export function repartirCobroEntrega(prep: Pick<PreparacionCobroEntrega, 'anteriores' | 'posteriores'>, saldoPedido: number, monto: number): RepartoCobroEntrega {
  const antes = repartirCobroFiado(prep.anteriores, monto)
  const restoCentavos = Math.round(antes.sobrante * 100)
  const alPedidoCentavos = Math.max(0, Math.min(restoCentavos, Math.round(saldoPedido * 100)))
  const despues = repartirCobroFiado(prep.posteriores, (restoCentavos - alPedidoCentavos) / 100)
  return { anteriores: antes.aplicaciones, alPedido: alPedidoCentavos / 100, posteriores: despues.aplicaciones, sobrante: despues.sobrante }
}

export function sumarCobroFiado(pagos: LineaCobroFiado[]): number {
  return pagos.reduce((sum, pago) => sum + Math.round(pago.monto * 100), 0) / 100
}
