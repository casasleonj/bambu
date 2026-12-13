// TEMPORAL-SIN-EMBARQUE(#472): lógica pura de la pantalla «Registrar entrega».
// Sin React ni red, para probarla aislada. El SERVIDOR es la autoridad de las
// reglas (ver `EntregarPedidoUseCase`); aquí solo se anticipan para guiar a
// quien usa la pantalla con mensajes sencillos antes de enviar.
import { valorEntregadoPedidoCentavos } from '@/lib/valor-entregado-pedido'
import { importeEntregaCentavos } from '@/shared/domain/unit-price'
import { repartirCobroEntrega, type PreparacionCobroEntrega, type RepartoCobroEntrega } from '@/lib/fiados-cobro'

export type MetodoCobro = 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA'

/** Medios de pago que se ofrecen, en el orden en que se muestran. */
export const METODOS_COBRO: ReadonlyArray<{ valor: MetodoCobro; etiqueta: string; enFrase: string }> = [
  { valor: 'EFECTIVO', etiqueta: 'Efectivo', enFrase: 'efectivo' },
  { valor: 'TRANSFERENCIA', etiqueta: 'Transferencia', enFrase: 'transferencia' },
  { valor: 'NEQUI', etiqueta: 'Nequi', enFrase: 'Nequi' },
  { valor: 'DAVIPLATA', etiqueta: 'Daviplata', enFrase: 'Daviplata' },
]
export const etiquetaMetodo = (m: MetodoCobro): string => METODOS_COBRO.find((x) => x.valor === m)?.etiqueta ?? m

/** Una línea del cobro: un medio de pago y cuánto se recibió con él (#498). */
export interface LineaCobro {
  metodo: MetodoCobro
  /** Texto tal como lo escribe la persona; vacío = sin cobro en esta línea. */
  monto: string
}
export type QuienRecibio = 'REPARTIDOR' | 'OFICINA'

export interface PedidoParaEntrega {
  id: string
  numero: number
  canal: string
  clienteId: string
  nombreCliente: string
  total: number
  totalPagado: number
  /** Repartidor ya fijado por una entrega anterior de este pedido. */
  entregadoPorId?: string | null
  items: Array<{ producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number; precio?: number }>
}

export interface Repartidor { id: string; nombre: string }

export interface DatosEntrega {
  /** `null` = todavía sin elegir. */
  alcance: 'COMPLETA' | 'MENOS' | null
  /** Unidades que se entregan AHORA por producto (solo cuando `alcance === 'MENOS'`). */
  cantidades: Record<string, number>
  regalos?: Record<string, number>
  repartidorId: string
  /** YYYY-MM-DD (calendario de Bogotá). */
  fecha: string
  /** Líneas del cobro (#498): una por medio de pago. Siempre hay al menos una. */
  lineas: LineaCobro[]
  /** Quién recibió el dinero completo (una sola persona para todas las líneas). */
  quienRecibio: QuienRecibio | null
  /** YYYY-MM-DD */
  promesa: string
  nota: string
}

export const DIAS_MAX_ATRAS = 7
export const CLIENTE_ANONIMO = 'CONSUMIDOR_FINAL'

export const pesos = (n: number): string => `$${Math.round(n).toLocaleString('es-CO')}`

export function hoyBogota(ahora: Date = new Date()): string {
  return ahora.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
}

/** «25 de octubre» a partir de YYYY-MM-DD (mediodía de Bogotá: sin saltos de día por zona horaria). */
export function fechaLarga(dia: string): string {
  return new Date(`${dia}T12:00:00-05:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', timeZone: 'America/Bogota' })
}

export function sumarDias(dia: string, dias: number): string {
  const d = new Date(`${dia}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

/** Unidades que faltan por entregar en cada línea. */
export function pendientes(p: PedidoParaEntrega): Array<{ producto: string; pendiente: number; pendienteRegalo?: number }> {
  return p.items
    .map((i) => ({ producto: i.producto, pendiente: Math.max(0, i.cantPedido - i.cantEntrega),
      ...((i.cantRegaloPedido ?? 0) > 0 ? { pendienteRegalo: Math.max(0, (i.cantRegaloPedido ?? 0) - (i.cantRegaloEntrega ?? 0)) } : {}),
    }))
    .filter((i) => i.pendiente + (i.pendienteRegalo ?? 0) > 0)
}

export function datosIniciales(p: PedidoParaEntrega, ahora: Date = new Date()): DatosEntrega {
  return {
    alcance: null,
    cantidades: Object.fromEntries(pendientes(p).map((i) => [i.producto, i.pendiente])),
    regalos: {},
    repartidorId: p.entregadoPorId ?? '',
    fecha: hoyBogota(ahora),
    lineas: [{ metodo: 'EFECTIVO', monto: '' }],
    quienRecibio: null,
    promesa: '',
    nota: '',
  }
}

/** Unidades que se entregarán ahora, por producto. */
export function itemsAEntregar(p: PedidoParaEntrega, d: DatosEntrega): Array<{ producto: string; cantidad: number; cantidadRegalo?: number }> {
  const pend = pendientes(p)
  if (d.alcance === 'COMPLETA') return pend.map((i) => ({ producto: i.producto, cantidad: i.pendiente,
    ...(i.pendienteRegalo !== undefined ? { cantidadRegalo: i.pendienteRegalo } : {}),
  }))
  return pend
    .map((i) => ({ producto: i.producto, cantidad: Math.min(i.pendiente, Math.max(0, Math.floor(d.cantidades[i.producto] ?? 0))),
      ...(i.pendienteRegalo !== undefined ? { cantidadRegalo: Math.min(i.pendienteRegalo, Math.max(0, Math.floor(d.regalos?.[i.producto] ?? 0))) } : {}),
    }))
    .filter((i) => i.cantidad + (i.cantidadRegalo ?? 0) > 0)
}

export function parsearMonto(texto: string): number {
  const limpio = texto.replace(/[^0-9.,]/g, '').replace(/\./g, '').replace(',', '.')
  const n = Number(limpio)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Líneas con dinero (monto mayor que cero), ya como números. */
export function lineasConMonto(d: DatosEntrega): Array<{ metodo: MetodoCobro; monto: number }> {
  return d.lineas
    .map((l) => ({ metodo: l.metodo, monto: parsearMonto(l.monto) }))
    .filter((l) => l.monto > 0)
}

/** Todo lo recibido: la suma de las líneas. */
export function montoNumero(d: DatosEntrega): number {
  return lineasConMonto(d).reduce((s, l) => s + l.monto, 0)
}

/**
 * Error de cada línea (misma posición que `d.lineas`; `undefined` = bien): un texto que no es un
 * monto, o un medio repetido (los montos del mismo medio se suman en una sola línea).
 */
export function erroresLineas(d: DatosEntrega): Array<string | undefined> {
  const vistos = new Set<MetodoCobro>()
  return d.lineas.map((l) => {
    const escrito = l.monto.trim() !== ''
    const monto = parsearMonto(l.monto)
    if (escrito && monto <= 0) return 'Escribe un monto mayor que cero.'
    if (monto <= 0) return undefined
    if (vistos.has(l.metodo)) return `Ya hay una línea de ${etiquetaMetodo(l.metodo)}: suma los montos en una sola.`
    vistos.add(l.metodo)
    return undefined
  })
}

export function saldoActual(p: PedidoParaEntrega): number {
  return Math.max(0, p.total - p.totalPagado)
}

/** #1203: otras deudas del cliente, leídas del servidor (mismo cálculo que aplica al guardar). */
export type DeudasCliente = Pick<PreparacionCobroEntrega, 'anteriores' | 'posteriores'>

export const tieneOtrasDeudas = (deudas?: DeudasCliente | null): deudas is DeudasCliente =>
  Boolean(deudas && (deudas.anteriores.length > 0 || deudas.posteriores.length > 0))

/** Lo que el cliente ya debía en otros pedidos (sin este). */
export function deudaOtrosPedidos(deudas?: DeudasCliente | null): number {
  if (!tieneOtrasDeudas(deudas)) return 0
  return [...deudas.anteriores, ...deudas.posteriores].reduce((s, x) => s + Math.round((x.exigible ?? x.saldo) * 100), 0) / 100
}

/** Reparto del dinero recibido, del pedido más antiguo al más nuevo. `null` sin dinero o sin otras deudas. */
export function repartoCobro(p: PedidoParaEntrega, d: DatosEntrega, deudas?: DeudasCliente | null): RepartoCobroEntrega | null {
  const monto = montoNumero(d)
  if (monto <= 0 || !tieneOtrasDeudas(deudas)) return null
  return repartirCobroEntrega(deudas, saldoActual(p), monto)
}

/** Parte del dinero que paga ESTE pedido: todo, salvo que el cliente tenga otras deudas (#1203). */
export function montoAlPedido(p: PedidoParaEntrega, d: DatosEntrega, deudas?: DeudasCliente | null): number {
  const reparto = repartoCobro(p, d, deudas)
  return reparto ? reparto.alPedido : montoNumero(d)
}

/** ¿Esta entrega deja el pedido completo (todo lo pendiente se entrega)? */
export function completa(p: PedidoParaEntrega, d: DatosEntrega): boolean {
  const aEntregar = itemsAEntregar(p, d)
  return pendientes(p).every((pe) => {
    const a = aEntregar.find(i => i.producto === pe.producto)
    return (a?.cantidad ?? 0) >= pe.pendiente && (a?.cantidadRegalo ?? 0) >= (pe.pendienteRegalo ?? 0)
  })
}

/** Resumen físico/comercial del mismo delta que se enviará, solo si el pedido tiene regalos. */
export function resumenRegalos(p: PedidoParaEntrega, d: DatosEntrega): { fisicas: number; valor: number | null } | null {
  if (!p.items.some(i => (i.cantRegaloPedido ?? 0) > 0) || !d.alcance) return null
  const lineas = itemsAEntregar(p, d)
  let valor = 0
  for (const l of lineas) {
    const item = p.items.find(i => i.producto === l.producto)
    if (l.cantidad > 0 && (item?.precio === undefined || !Number.isFinite(item.precio))) {
      return { fisicas: lineas.reduce((s, i) => s + i.cantidad + (i.cantidadRegalo ?? 0), 0), valor: null }
    }
    if (l.cantidad > 0) valor += importeEntregaCentavos(item!.precio!, l.cantidad, item!.cantEntrega)
  }
  return { fisicas: lineas.reduce((s, i) => s + i.cantidad + (i.cantidadRegalo ?? 0), 0), valor: valor / 100 }
}

/** Previsión de la validación de promesa del servidor; no cambia la deuda ni sustituye su lectura. */
export function saldoEntregadoTrasEntrega(p: PedidoParaEntrega, d: DatosEntrega, fiadoParcialActivo = false, deudas?: DeudasCliente | null): number | null {
  if (!d.alcance) return 0
  const pagaPedido = montoAlPedido(p, d, deudas)
  const saldoCents = Math.max(0, Math.round((p.total - p.totalPagado - pagaPedido) * 100))
  if (completa(p, d)) return saldoCents / 100
  if (!fiadoParcialActivo || saldoCents === 0) return 0
  if (p.items.some(i => i.precio === undefined || !Number.isFinite(i.precio) || i.precio < 0)) return null
  const nuevas = new Map(itemsAEntregar(p, d).map(i => [i.producto, i.cantidad]))
  const entregadoCents = valorEntregadoPedidoCentavos({ total: p.total, estadoEntrega: 'PENDIENTE',
    items: p.items.map(i => ({ cantEntrega: i.cantEntrega + (nuevas.get(i.producto) ?? 0), precio: i.precio })) })
  return Math.max(0, Math.min(saldoCents, entregadoCents - Math.round((p.totalPagado + pagaPedido) * 100))) / 100
}

export type Errores = Partial<Record<'alcance' | 'cantidades' | 'repartidor' | 'fecha' | 'monto' | 'lineas' | 'quienRecibio' | 'promesa', string>>

export function validar(p: PedidoParaEntrega, d: DatosEntrega, ahora: Date = new Date(), fiadoParcialActivo = false, deudas?: DeudasCliente | null): Errores {
  const e: Errores = {}
  const hoy = hoyBogota(ahora)
  const esDomicilio = p.canal === 'DOMICILIO'

  if (!d.alcance) e.alcance = 'Indica si se entregó todo o menos.'
  const aEntregar = itemsAEntregar(p, d)
  if (d.alcance === 'MENOS') {
    const unidades = aEntregar.reduce((s, i) => s + i.cantidad + (i.cantidadRegalo ?? 0), 0)
    if (unidades <= 0) e.cantidades = 'Indica cuántas unidades se entregaron.'
    else if (completa(p, d)) e.cantidades = 'Marcaste todo lo pendiente: elige «Sí, se entregó todo».'
    if (pendientes(p).some(i => {
      const cantidad = d.cantidades[i.producto] ?? 0, regalo = d.regalos?.[i.producto] ?? 0
      return !Number.isSafeInteger(cantidad) || cantidad < 0 || cantidad > i.pendiente ||
        !Number.isSafeInteger(regalo) || regalo < 0 || regalo > (i.pendienteRegalo ?? 0)
    })) e.cantidades = 'Indica cantidades enteras dentro de lo pendiente, separando las unidades con precio y las de regalo.'
  }

  if (esDomicilio && !p.entregadoPorId && !d.repartidorId) e.repartidor = 'Elige quién entregó el pedido.'

  if (d.fecha > hoy) e.fecha = 'La fecha de entrega no puede ser futura.'
  else if (d.fecha < sumarDias(hoy, -DIAS_MAX_ATRAS)) e.fecha = `Solo se puede registrar una entrega de hasta ${DIAS_MAX_ATRAS} días atrás.`

  const monto = montoNumero(d)
  const saldo = saldoActual(p)
  if (erroresLineas(d).some(Boolean)) e.lineas = 'Revisa las líneas de pago.'
  // #1203: con otras deudas, lo que pasa del saldo de este pedido paga esas deudas o queda como saldo a favor.
  if (monto > saldo && !tieneOtrasDeudas(deudas)) e.monto = `El dinero recibido es mayor que lo que se debe (${pesos(saldo)}).`
  if (monto > 0 && !d.quienRecibio) e.quienRecibio = 'Indica quién recibió el dinero.'
  const repartidorElegido = Boolean(p.entregadoPorId || d.repartidorId)
  if (monto > 0 && d.quienRecibio === 'REPARTIDOR' && !repartidorElegido) {
    e.quienRecibio = 'Para decir que lo recibió el repartidor, elige primero quién fue.'
  }

  const saldoDespues = Math.max(0, saldo - montoAlPedido(p, d, deudas))
  const deudaEntregada = saldoEntregadoTrasEntrega(p, d, fiadoParcialActivo, deudas)
  if (saldoDespues > 0 && p.clienteId === CLIENTE_ANONIMO) {
    e.monto = 'No se puede dejar fiado a un cliente sin nombre. Registra el pago completo.'
  } else if (deudaEntregada === null) {
    e.monto = 'No se pudo comprobar el valor entregado. Actualiza el pedido antes de registrar.'
  } else if (deudaEntregada > 0) {
    if (!d.promesa) e.promesa = 'Si queda debiendo, necesitamos hasta cuándo promete pagar.'
    else if (d.promesa < hoy) e.promesa = 'La fecha de promesa no puede estar en el pasado.'
  }
  return e
}

export function hayErrores(e: Errores): boolean {
  return Object.keys(e).length > 0
}

/** Frases de la pantalla «Revisa antes de guardar», en palabras sencillas. */
export function resumen(p: PedidoParaEntrega, d: DatosEntrega, repartidores: Repartidor[], nombreProducto: (c: string) => string, fiadoParcialActivo = false, deudas?: DeudasCliente | null): string[] {
  const frases: string[] = []
  const aEntregar = itemsAEntregar(p, d)
  const total = completa(p, d)
  const nombreRep = repartidores.find((r) => r.id === (p.entregadoPorId || d.repartidorId))?.nombre
  const unidades = aEntregar.map((i) => i.cantidadRegalo !== undefined
    ? `${i.cantidad + i.cantidadRegalo} ${nombreProducto(i.producto)} (${i.cantidad} con precio + ${i.cantidadRegalo} de regalo)`
    : `${i.cantidad} ${nombreProducto(i.producto)}`).join(', ')

  frases.push(
    total
      ? `Se marca como ENTREGADO el ${fechaLarga(d.fecha)}.`
      : `Se registra una entrega parcial el ${fechaLarga(d.fecha)}: ${unidades}. El pedido sigue pendiente por lo que falta.`,
  )
  if (nombreRep) frases.push(`Lo entregó ${nombreRep}.`)

  const monto = montoNumero(d)
  if (monto > 0) {
    const quien = d.quienRecibio === 'REPARTIDOR' ? `Los tiene ${nombreRep ?? 'el repartidor'}` : 'Se pagaron en la oficina'
    const lineas = lineasConMonto(d)
    const detalle = lineas.length === 1
      ? `(${METODOS_COBRO.find((m) => m.valor === lineas[0].metodo)?.enFrase ?? lineas[0].metodo})`
      : `: ${lineas.map((l) => `${pesos(l.monto)} ${l.metodo === 'EFECTIVO' ? 'en' : 'por'} ${METODOS_COBRO.find((m) => m.valor === l.metodo)?.enFrase ?? l.metodo}`).join(' y ')}`
    frases.push(`Se recibieron ${pesos(monto)} ${detalle}. ${quien}.`.replace(' :', ':').replace(' ,', ','))
  }
  // #1203: cómo se reparte el dinero entre las deudas, del pedido más antiguo al más nuevo.
  const reparto = repartoCobro(p, d, deudas)
  if (reparto) {
    const partes = [
      ...reparto.anteriores.map((a) => `${pesos(a.montoAplicado)} al pedido #${a.numero}`),
      ...(reparto.alPedido > 0 ? [`${pesos(reparto.alPedido)} a este pedido`] : []),
      ...reparto.posteriores.map((a) => `${pesos(a.montoAplicado)} al pedido #${a.numero}`),
    ]
    frases.push(`El dinero paga primero lo más antiguo: ${partes.join(', ')}.`)
    if (reparto.sobrante > 0) frases.push(`Sobran ${pesos(reparto.sobrante)}: quedan como saldo a favor de ${p.nombreCliente}.`)
  }
  const saldoDespues = Math.max(0, saldoActual(p) - montoAlPedido(p, d, deudas))
  const deudaEntregada = saldoEntregadoTrasEntrega(p, d, fiadoParcialActivo, deudas)
  if (deudaEntregada === null) {
    frases.push('No se pudo comprobar el valor entregado. Actualiza el pedido antes de registrar.')
  } else if (deudaEntregada > 0) {
    frases.push(`Quedan debiendo ${pesos(deudaEntregada)}${total ? '' : ' de lo entregado'} hasta el ${fechaLarga(d.promesa)}.`)
  } else if (saldoDespues > 0 && fiadoParcialActivo) {
    frases.push(`Lo entregado está cubierto por los pagos. Queda ${pesos(saldoDespues)} de saldo comercial por mercancía pendiente.`)
  } else if (saldoDespues > 0) {
    frases.push(`Falta cobrar ${pesos(saldoDespues)} del pedido.`)
  } else {
    frases.push('El pedido queda pagado completo.')
  }
  if (tieneOtrasDeudas(deudas) && monto <= 0) frases.push(`${p.nombreCliente} ya debía ${pesos(deudaOtrosPedidos(deudas))} de otros pedidos; no cambian.`)
  return frases
}

/** Cuerpo de `POST /api/pedidos/[id]/gestion-admin/entrega`. */
export function armarPayload(p: PedidoParaEntrega, d: DatosEntrega, offlineId: string, ahora: Date = new Date()) {
  const monto = montoNumero(d)
  const hoy = hoyBogota(ahora)
  return {
    offlineId,
    itemsEntregados: itemsAEntregar(p, d),
    ...(d.repartidorId && !p.entregadoPorId ? { repartidorId: d.repartidorId } : {}),
    ...(monto > 0 && d.quienRecibio
      ? { recibioDinero: d.quienRecibio, pagos: lineasConMonto(d) }
      : {}),
    // Hoy = el instante actual; otro día = mediodía de Bogotá (evita saltos de día por zona horaria).
    ...(d.fecha !== hoy ? { fechaEntrega: `${d.fecha}T17:00:00.000Z`, precisionFecha: 'DIA' as const } : {}),
    ...(d.promesa ? { promesaPagoFecha: d.promesa } : {}),
    ...(d.nota.trim() ? { nota: d.nota.trim() } : {}),
  }
}
