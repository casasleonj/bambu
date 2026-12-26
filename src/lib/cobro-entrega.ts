/**
 * Cobro en la puerta (repartidor) — regla pura, sin UI (issue #318).
 *
 * El estado de pago NO se elige: el servidor lo deduce de lo cobrado contra lo que
 * se debe. Esta función solo anticipa ese resultado para mostrárselo al repartidor
 * antes de confirmar y decide si lo cobrado deja una deuda que él puede dejar:
 *
 *  - cobra todo           → PAGADO;
 *  - cobra algo           → PARCIAL (el resto queda como deuda);
 *  - no cobra nada        → FIADO (todo queda como deuda).
 *
 * Antifraude (decisión del PO, opción A): el repartidor NO crea crédito por su
 * cuenta. Dejar deuda solo es posible si la oficina ya la había aceptado (el
 * pedido trae `promesaPagoFecha`) y el cliente es un deudor real (no la venta
 * anónima). En cualquier otro caso no entrega: el pedido vuelve en el embarque.
 * El servidor aplica la misma regla (`FIADO_NO_AUTORIZADO`); esto es solo la
 * anticipación para la pantalla.
 *
 * #1224 (decisión del PO, 13-dic-2026): si el cliente ya debía otros pedidos (`deudas`), lo recibido paga primero
 * el fiado más antiguo, luego el pedido de hoy, luego los más nuevos, y lo que sobre queda a su favor (mismo reparto
 * que la oficina, #1203). Entonces la regla mira la deuda total: si lo recibido es al menos el saldo de hoy, la
 * deuda no sube y se entrega sin promesa; si es menos, hace falta que la oficina haya aceptado la deuda.
 */
import { repartirCobroEntrega, type DeudaFiado, type RepartoCobroEntrega } from './fiados-cobro'

export type EstadoCobro = 'PAGADO' | 'PARCIAL' | 'FIADO'

export interface CobroEntregaInput {
  /** Lo que el cliente debe por lo que se entrega ahora (saldo del pedido). */
  saldo: number
  /** #429: si hay FIFO, el cupo de aplicación sigue siendo contractual. */
  saldoContractual?: number
  /** #429: solo la nueva deuda exigible de esta entrega necesita autorización. */
  umbralNuevaDeuda?: number
  /** Lo que el repartidor dice haber cobrado. */
  monto: number
  /** La oficina aceptó de antemano que este pedido quede a deber. */
  deudaAceptada: boolean
  /** Venta anónima (CONSUMIDOR_FINAL): la deuda no puede quedar a cargo de nadie. */
  esAnonimo: boolean
  /** #1224: otras deudas del cliente partidas alrededor de este pedido. Sin ellas, la regla de siempre. */
  deudas?: DeudasRuta | null
}

/** #1224: otras deudas del cliente, antes y después del pedido que se entrega (orden del reparto). */
export interface DeudasRuta {
  anteriores: DeudaFiado[]
  posteriores: DeudaFiado[]
}

/** #1224: cómo queda la deuda del cliente cuando hay otras deudas que se pagan primero. */
export interface RepartoRuta {
  reparto: RepartoCobroEntrega
  /** Lo que el cliente debía en total antes de este cobro, incluido el pedido de hoy. */
  deudaAntes: number
  /** Lo que queda debiendo en total después de este cobro. */
  deudaDespues: number
}

export interface CobroEntregaResultado {
  /** Monto saneado: nunca negativo ni mayor que el saldo. */
  montoAplicado: number
  /** Lo que queda por cobrar tras este cobro. */
  restante: number
  estado: EstadoCobro
  /** ¿Puede confirmarse la entrega con este cobro? */
  permitido: boolean
  motivoBloqueo?: 'VENTA_ANONIMA' | 'FIADO_NO_AUTORIZADO'
  /** Frase corta para la pantalla; el monto restante lo compone la UI con formato de moneda. */
  mensaje: string
  /** #1224: presente solo si hay otras deudas. Entonces `montoAplicado` es todo lo recibido (sin tope). */
  ruta?: RepartoRuta
}

const centavos = (n: number) => Math.round(n * 100)

const deudaDe = (d: DeudaFiado) => centavos(d.exigible ?? d.saldo)

export function calcularCobroEntrega(input: CobroEntregaInput): CobroEntregaResultado {
  const otras = input.deudas ? [...input.deudas.anteriores, ...input.deudas.posteriores] : []
  if (otras.length && !input.esAnonimo) return conOtrasDeudas(input, input.deudas!, otras)
  const saldoC = Math.max(0, centavos(input.saldo))
  const pedidoC = Number.isFinite(input.monto) ? centavos(input.monto) : 0
  const aplicadoC = Math.min(Math.max(0, pedidoC), saldoC)
  const restanteC = saldoC - aplicadoC
  const montoAplicado = aplicadoC / 100
  const restante = restanteC / 100

  if (restanteC === 0) {
    return { montoAplicado, restante, estado: 'PAGADO', permitido: true, mensaje: 'Queda pagado.' }
  }

  const estado: EstadoCobro = aplicadoC > 0 ? 'PARCIAL' : 'FIADO'
  const etiqueta = estado === 'PARCIAL' ? 'parcial' : 'fiado'

  if (input.esAnonimo) {
    return {
      montoAplicado, restante, estado, permitido: false, motivoBloqueo: 'VENTA_ANONIMA',
      mensaje: 'Una venta sin cliente registrado debe pagarse completa.',
    }
  }
  if (!input.deudaAceptada) {
    return {
      montoAplicado, restante, estado, permitido: false, motivoBloqueo: 'FIADO_NO_AUTORIZADO',
      mensaje: 'La oficina no autorizó dejar esta deuda. No lo entregues: se devuelve al cerrar el embarque.',
    }
  }
  return { montoAplicado, restante, estado, permitido: true, mensaje: `Quedará ${etiqueta}.` }
}

function conOtrasDeudas(input: CobroEntregaInput, deudas: NonNullable<CobroEntregaInput['deudas']>, otras: DeudaFiado[]): CobroEntregaResultado {
  const saldoC = Math.max(0, centavos(input.saldo))
  const recibidoC = Number.isFinite(input.monto) ? Math.max(0, centavos(input.monto)) : 0
  const cupoC = Math.max(saldoC, centavos(input.saldoContractual ?? input.saldo))
  const reparto = repartirCobroEntrega(deudas, cupoC / 100, recibidoC / 100)
  const alPedidoC = centavos(reparto.alPedido)
  const restanteC = Math.max(0, saldoC - alPedidoC)
  const deudaAntesC = otras.reduce((s, d) => s + deudaDe(d), 0) + saldoC
  const aplicadoOtrosC = [...reparto.anteriores, ...reparto.posteriores].reduce((s, a) => s + centavos(a.montoAplicado), 0)
  const deudaDespuesC = Math.max(0, deudaAntesC - aplicadoOtrosC - Math.min(alPedidoC, saldoC))
  const ruta: RepartoRuta = { reparto, deudaAntes: deudaAntesC / 100, deudaDespues: deudaDespuesC / 100 }
  const base = { montoAplicado: recibidoC / 100, restante: restanteC / 100, ruta }

  if (restanteC === 0) return { ...base, estado: 'PAGADO', permitido: true, mensaje: 'Queda pagado.' }
  const estado: EstadoCobro = alPedidoC > 0 ? 'PARCIAL' : 'FIADO'
  // La deuda total no sube: lo recibido cubre al menos lo que vale hoy (misma regla que el servidor).
  if (recibidoC >= centavos(input.umbralNuevaDeuda ?? input.saldo)) return { ...base, estado, permitido: true, mensaje: 'La deuda no sube. Puedes entregar.' }
  if (!input.deudaAceptada) {
    return { ...base, estado, permitido: false, motivoBloqueo: 'FIADO_NO_AUTORIZADO',
      mensaje: 'La oficina no autorizó dejarle más deuda. No lo entregues: se devuelve al cerrar el embarque.' }
  }
  return { ...base, estado, permitido: true, mensaje: `Quedará ${estado === 'PARCIAL' ? 'parcial' : 'fiado'}.` }
}
