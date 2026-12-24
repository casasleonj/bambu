import { getPedidoClienteDisplay } from './pedido-display'
// #631 — Desglose del dinero cobrado en el día por origen y medio, lista de a quién se fió y detalle de los pagos
// digitales por confirmar. BONO es crédito aplicado, no dinero nuevo (#745).

import { esCreditoAplicado } from '@/lib/cobro-naturaleza'

const aCentavos = (v: unknown): number => Math.round(Number(v ?? 0) * 100)
const deCentavos = (c: number): number => c / 100

export interface PagoParaDesglose {
  metodo: string
  monto: unknown
  /** Fecha del pedido sobre el que se cobró (regla anterior; solo se usa si no llega `clasificacion`). */
  pedidoFecha: Date
  /** #796: reparto en centavos por fecha de ENTREGA (ver `cobro-clasificacion.ts`). */
  clasificacion?: { ventaDiaCentavos: number; carteraCentavos: number; aproximado: boolean }
  /** Número del pedido, para listar los cobros de fecha aproximada. */
  pedidoNumero?: number
  /** #885: pedido del cobro, para separar el pago por adelantado de lo que salió hoy. */
  pedidoId?: string
  /** #1183: evidencia de este pago, de la misma consulta y partición. Nunca se infiere confirmación por método. */
  evidenciaReporte?: { id: string; cliente: string; fecha: string; confirmacion: string | null }
}

/** #885: valor de lo que salió hoy por pedido (misma valoración que «Entregado hoy»). */
export interface OpcionesAnticipo {
  entregadoHoyPorPedidoCentavos: ReadonlyMap<string, number>
  /** Pedidos cuyo valor de hoy no se pudo calcular: no se les inventa un adelanto. */
  pedidosSinPrecio: ReadonlySet<string>
  detalleReporte?: boolean
}

export interface ParteDesglose {
  efectivo: number
  digital: number
  total: number
  /** Solo dinero nuevo digital (Nequi, transferencia, Daviplata). BONO no entra aquí. */
  porMetodo: Record<string, number>
}

export interface DetallePagoReporte {
  id: string
  cliente: string
  fecha: string
  confirmacion: string | null
  pedidoNumero: number | null
  metodo: string
  origen: 'ENTREGA' | 'CARTERA' | 'ANTICIPO'
  monto: number
  aproximado: boolean
}

export interface DesgloseCobros {
  ventasHoy: ParteDesglose
  fiadosAnteriores: ParteDesglose
  /** #885: dinero que entró hoy por producto que aún no sale. Ausente en cierres con la regla anterior. */
  anticipos?: ParteDesglose
  /** Abonos independientes menos ajustes de cobros (neto); el efectivo sale de `totalEfectivo`. */
  abonos: ParteDesglose & { independientes: number; ajustes: number }
  efectivo: number
  digital: number
  total: number
  /** Lo que dice «Cobros de la fecha» (cobroVentasHoy + cobroCartera). */
  esperado: number
  diferencia: number
  cuadra: boolean
  /** #796: cobros clasificados por la fecha de creación porque el pedido entregado no tiene fecha de entrega. */
  aproximados?: { cantidad: number; monto: number; pedidos: number[] }
  detallePagosReporte?: DetallePagoReporte[]
}

function parteVacia(): { efectivo: number; digital: number; porMetodo: Record<string, number> } {
  return { efectivo: 0, digital: 0, porMetodo: {} }
}

function cerrarParte(p: { efectivo: number; digital: number; porMetodo: Record<string, number> }): ParteDesglose {
  const porMetodo: Record<string, number> = {}
  for (const [m, c] of Object.entries(p.porMetodo)) if (c !== 0) porMetodo[m] = deCentavos(c)
  return { efectivo: deCentavos(p.efectivo), digital: deCentavos(p.digital), total: deCentavos(p.efectivo + p.digital), porMetodo }
}

export function desglosarCobros(
  pagos: readonly PagoParaDesglose[],
  desde: Date,
  hasta: Date,
  abonos: { abonosIndependientes: number; ajustesDeCobros: number; total: number; totalEfectivo: number },
  esperado: number,
  opciones?: OpcionesAnticipo,
): DesgloseCobros {
  const hoy = parteVacia()
  const anteriores = parteVacia()
  const adelantado = parteVacia()
  // #885: cuánto de lo clasificado como «venta del día» supera lo que salió hoy del pedido.
  // Ese exceso es un pago por adelantado; se toma de los ÚLTIMOS pagos del pedido.
  const excesoPorPago = new Map<number, number>()
  if (opciones) {
    const porPedido = new Map<string, number[]>()
    pagos.forEach((p, i) => {
      if (!p.pedidoId || !p.clasificacion || esCreditoAplicado(p.metodo)) return
      porPedido.set(p.pedidoId, [...(porPedido.get(p.pedidoId) ?? []), i])
    })
    for (const [pedidoId, indices] of porPedido) {
      if (opciones.pedidosSinPrecio.has(pedidoId)) continue
      const cobradoDia = indices.reduce((s, i) => s + pagos[i].clasificacion!.ventaDiaCentavos, 0)
      let exceso = cobradoDia - (opciones.entregadoHoyPorPedidoCentavos.get(pedidoId) ?? 0)
      for (let k = indices.length - 1; k >= 0 && exceso > 0; k--) {
        const i = indices[k]
        const tomar = Math.min(exceso, Math.max(0, pagos[i].clasificacion!.ventaDiaCentavos))
        if (tomar > 0) excesoPorPago.set(i, tomar)
        exceso -= tomar
      }
    }
  }
  const sumar = (destino: ReturnType<typeof parteVacia>, metodo: string, c: number) => {
    if (c === 0) return
    if (metodo === 'EFECTIVO') destino.efectivo += c
    else {
      destino.digital += c
      destino.porMetodo[metodo] = (destino.porMetodo[metodo] ?? 0) + c
    }
  }
  const detallePagosReporte: DetallePagoReporte[] = []
  const detalle = (p: PagoParaDesglose, origen: DetallePagoReporte['origen'], c: number, aproximado: boolean) => {
    if (!p.evidenciaReporte || c === 0) return
    detallePagosReporte.push({ ...p.evidenciaReporte, pedidoNumero: p.pedidoNumero ?? null, metodo: p.metodo, origen, monto: deCentavos(c), aproximado })
  }
  let aproxCantidad = 0
  let aproxCentavos = 0
  const aproxPedidos = new Set<number>()
  pagos.forEach((p, i) => {
    // #745: BONO es crédito aplicado, tampoco cuenta en clasificación #796.
    if (esCreditoAplicado(p.metodo)) return
    if (p.clasificacion) {
      const adelanto = excesoPorPago.get(i) ?? 0
      sumar(hoy, p.metodo, p.clasificacion.ventaDiaCentavos - adelanto)
      sumar(adelantado, p.metodo, adelanto)
      sumar(anteriores, p.metodo, p.clasificacion.carteraCentavos)
      detalle(p, 'ENTREGA', p.clasificacion.ventaDiaCentavos - adelanto, p.clasificacion.aproximado)
      detalle(p, 'ANTICIPO', adelanto, p.clasificacion.aproximado)
      detalle(p, 'CARTERA', p.clasificacion.carteraCentavos, p.clasificacion.aproximado)
      if (p.clasificacion.aproximado) {
        aproxCantidad += 1
        aproxCentavos += p.clasificacion.ventaDiaCentavos + p.clasificacion.carteraCentavos
        if (p.pedidoNumero !== undefined) aproxPedidos.add(p.pedidoNumero)
      }
      return
    }
    const esHoy = p.pedidoFecha >= desde && p.pedidoFecha < hasta
    sumar(esHoy ? hoy : anteriores, p.metodo, aCentavos(p.monto))
    detalle(p, esHoy ? 'ENTREGA' : 'CARTERA', aCentavos(p.monto), true)
  })
  const abEfectivo = aCentavos(abonos.totalEfectivo)
  const abDigital = aCentavos(abonos.total) - abEfectivo
  const ab = cerrarParte({ efectivo: abEfectivo, digital: abDigital, porMetodo: {} })
  const ventasHoy = cerrarParte(hoy)
  const fiadosAnteriores = cerrarParte(anteriores)
  const anticipos = cerrarParte(adelantado)
  const efectivo = deCentavos(aCentavos(ventasHoy.efectivo) + aCentavos(fiadosAnteriores.efectivo) + aCentavos(anticipos.efectivo) + abEfectivo)
  const digital = deCentavos(aCentavos(ventasHoy.digital) + aCentavos(fiadosAnteriores.digital) + aCentavos(anticipos.digital) + abDigital)
  const total = deCentavos(aCentavos(efectivo) + aCentavos(digital))
  const diferencia = deCentavos(aCentavos(total) - aCentavos(esperado))
  return {
    ventasHoy,
    fiadosAnteriores,
    ...(opciones ? { anticipos } : {}),
    abonos: { ...ab, independientes: abonos.abonosIndependientes, ajustes: abonos.ajustesDeCobros },
    efectivo, digital, total, esperado, diferencia, cuadra: diferencia === 0,
    aproximados: { cantidad: aproxCantidad, monto: deCentavos(aproxCentavos), pedidos: [...aproxPedidos].sort((a, b) => a - b) },
    ...(opciones?.detalleReporte && pagos.every(p => p.evidenciaReporte !== undefined) ? { detallePagosReporte } : {}),
  }
}

export interface PedidoParaFiado {
  id: string
  numero: number
  clienteId: string
  total: unknown
  totalPagado: unknown
  saldo: unknown
  /** Saldo de mercancía entregada calculado por el lector común. */
  exigible?: number
  promesaPagoFecha: Date | null
  cliente: { nombre: string; apellido: string | null } | null
  /** #1006: negocio al que se hizo el pedido; gana sobre el nombre de la persona. */
  negocioId?: string | null
  negocio?: { nombre: string } | null
}

/**
 * #1006: mismo nombre que en Pedidos y Fiados (`getPedidoClienteDisplay`):
 * el negocio es el principal y la persona queda como subtexto.
 */
function nombreVisible(
  clienteId: string,
  cliente: { nombre: string; apellido: string | null } | null,
  negocio: { id: string | null | undefined; nombre: string | undefined },
): { cliente: string; clienteDe?: string } {
  if (!cliente) return { cliente: 'Sin cliente' }
  const d = getPedidoClienteDisplay({
    clienteId, nombreCli: cliente.nombre, apellidoCli: cliente.apellido,
    negocioId: negocio.id, nombreNegocioCli: negocio.nombre,
  })
  return { cliente: d.nombrePrincipal, ...(d.subtextoPersona ? { clienteDe: d.subtextoPersona } : {}) }
}

export interface FiadoDelDia {
  pedidoId: string
  numero: number
  clienteId: string
  cliente: string
  /** #1006: «de {persona}» cuando el pedido es de un negocio. */
  clienteDe?: string
  total: number
  pagado: number
  saldo: number
  saldoComercial?: number
  /** YYYY-MM-DD en hora de Bogotá, o null si no se prometió fecha. */
  promesaPago: string | null
}

const fechaBogota = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)

/** Pedidos del día que quedaron con saldo (aunque hayan pagado una parte). Su suma es el «Fiado» del cierre. */
export function listarFiadosDelDia(pedidos: readonly PedidoParaFiado[]): FiadoDelDia[] {
  return pedidos
    .filter((p) => aCentavos(p.exigible ?? p.saldo) > 0)
    .map((p) => ({
      pedidoId: p.id,
      numero: p.numero,
      clienteId: p.clienteId,
      ...nombreVisible(p.clienteId, p.cliente, { id: p.negocioId, nombre: p.negocio?.nombre }),
      total: Number(p.total),
      pagado: Number(p.totalPagado),
      saldo: p.exigible ?? Number(p.saldo),
      ...(p.exigible === undefined ? {} : { saldoComercial: Number(p.saldo) }),
      promesaPago: p.promesaPagoFecha ? fechaBogota(p.promesaPagoFecha) : null,
    }))
    .sort((a, b) => a.numero - b.numero)
}

export interface PagoPorConfirmarRaw {
  id: string
  metodo: string
  monto: unknown
  createdAt: Date
  pedido: {
    id: string
    numero: number
    negocioId?: string | null
    negocio?: { nombre: string } | null
    cliente: { id: string; nombre: string; apellido: string | null } | null
    factura: { numero: string } | null
  }
}

export interface PagoPorConfirmarDetalle {
  pagoId: string
  pedidoId: string
  numero: number
  clienteId: string | null
  cliente: string
  /** #1006: «de {persona}» cuando el pedido es de un negocio. */
  clienteDe?: string
  factura: string | null
  fecha: string
  metodo: string
  monto: number
}

export function detallarPorConfirmar(rows: readonly PagoPorConfirmarRaw[]): PagoPorConfirmarDetalle[] {
  return rows.map((r) => ({
    pagoId: r.id,
    pedidoId: r.pedido.id,
    numero: r.pedido.numero,
    clienteId: r.pedido.cliente?.id ?? null,
    ...nombreVisible(r.pedido.cliente?.id ?? '', r.pedido.cliente, { id: r.pedido.negocioId, nombre: r.pedido.negocio?.nombre }),
    factura: r.pedido.factura?.numero ?? null,
    fecha: r.createdAt.toISOString(),
    metodo: r.metodo,
    monto: Number(r.monto),
  }))
}

export interface GastoParaLista {
  metodoPago?: string | null
  id: string
  categoria: string
  descripcion: string
  monto: unknown
  fecha: Date
  responsable: string | null
  createdBy: { nombre: string; username: string } | null
  embarqueId?: string | null
  trabajadorId?: string | null
  esPagoPersonal?: boolean
  /** #1264: referencia explícita y nullable al pago de Nómina que originó el egreso (solo efectivo dentro de caja). */
  nominaId?: string | null
}

export interface GastoDelDia {
  metodoPago?: string | null
  id: string
  categoria: string
  descripcion: string
  monto: number
  fecha: string
  /** Para registros nuevos es exclusivamente la persona que capturó. */
  registro: string | null
  /** No confundir responsable del desembolso con quien registró. */
  responsable?: string | null
  /** Los cierres históricos anteriores carecen de esta garantía. */
  registroConfiable?: boolean
  origen?: 'NOMINA' | 'EMBARQUES' | 'GASTOS'
  /** #1264: referencia explícita al pago de Nómina que originó este gasto (solo efectivo dentro de caja). */
  nominaId?: string | null
}

/** #646: los gastos del día uno por uno; su suma es «Gastos» del cierre. */
export function listarGastosDelDia(gastos: readonly GastoParaLista[]): GastoDelDia[] {
  return gastos.map((g) => ({
    id: g.id,
    categoria: g.categoria,
    descripcion: g.descripcion,
    monto: Number(g.monto),
    ...(g.metodoPago !== undefined ? { metodoPago: g.metodoPago } : {}),
    ...(g.nominaId ? { nominaId: g.nominaId } : {}),
    fecha: g.fecha.toISOString(),
    registro: g.createdBy ? (g.createdBy.nombre.trim() || g.createdBy.username) : null,
    responsable: g.responsable?.trim() || null,
    registroConfiable: true,
    origen: g.categoria === 'NOMINA' || g.esPagoPersonal || g.trabajadorId ||
      g.descripcion.startsWith('Reversión nómina anulada -')
      ? 'NOMINA' : g.embarqueId ? 'EMBARQUES' : 'GASTOS',
  }))
}
