import { leerReservaParcial, pendienteReservado } from '@/modules/embarques/domain/services/reserva-parcial.service'
import { importeLineaCentavos } from '@/shared/domain/unit-price'
import { errorDeclaracionFechaVentaLibre } from '@/lib/declaracion-fecha-venta-libre-630'
/**
 * Lógica pura del cierre de embarque V2 (épica #447, Fase A).
 *
 * Sin React ni red: todo lo que decide qué ve y qué puede hacer el asistente
 * vive aquí para poder probarlo. Refleja las reglas ya vigentes del backend
 * (no define reglas nuevas):
 *  - PR-1 / B-12: `COMPLETO` exige acumulado = pedido; lo que falta queda
 *    pendiente en el MISMO pedido (`PARCIAL`), sin pedido hijo.
 *  - B-08: `NO_ENTREGADO` = 0 unidades nuevas en esta misión.
 *  - PR-2: `pagos` es dinero NUEVO de la misión; el cobro no puede exceder el
 *    saldo previo (`PAGOS_EXCEDIDOS`).
 *  - CierreEmbarqueService: discrepancia = |cargadas − entregadas − devueltas
 *    − cambios − rotas| por producto (faltantes + sobrantes).
 */

import type { CuadrePedido, Pedido, PagoItem, ProductoRetorno, VentaLibre } from './types'
import { calcularTotalEntregado } from './types'
import type { DeudasRuta } from '@/lib/cobro-entrega'
import type { RecibidoEnRuta } from '@/lib/cierre-recibido-ruta'
import { repartirCobroEntrega, type RepartoCobroEntrega } from '@/lib/fiados-cobro'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'

type EntKey = keyof CuadrePedido['productosEntregados']

export interface LineaEntrega {
  key: EntKey
  codigo: string
  label: string
  pidio: number
  yaEntregado: number
  pendiente: number
  asignada?: number
  ahora: number
  /** Lo que quedaría sin entregar tras esta misión (≥ 0). */
  falta: number
  /** Lo que se intenta entregar por encima del pendiente (≥ 0). */
  exceso: number
}

export type EstadoEntrega = CuadrePedido['entregado']

export interface ResultadoEntrega {
  estado: EstadoEntrega
  totalAhora: number
  totalFalta: number
  totalExceso: number
  hayExceso: boolean
  /** Hay pendiente y se entrega algo: el asistente debe decir qué pasa con el resto. */
  requiereDecision: boolean
}

const BASE: Array<{ key: EntKey; ped: keyof Pedido; ent: keyof Pedido; codigo: string; label: string }> = [
  { key: 'cPacaAguaEnt', ped: 'cPacaAguaPed', ent: 'cPacaAguaEnt', codigo: 'PACA_AGUA', label: 'Paca de agua' },
  { key: 'cPacaHieloEnt', ped: 'cPacaHieloPed', ent: 'cPacaHieloEnt', codigo: 'PACA_HIELO', label: 'Paca de hielo' },
  { key: 'cBolsaAguaEnt', ped: 'cBolsaAguaPed', ent: 'cBolsaAguaEnt', codigo: 'BOLSA_AGUA', label: 'Bolsa de agua' },
  { key: 'cBolsaHieloEnt', ped: 'cBolsaHieloPed', ent: 'cBolsaHieloEnt', codigo: 'BOLSA_HIELO', label: 'Bolsa de hielo' },
]

/** Cancelado o anulado: no se entrega ni se cierra (ADR-CIERRE-002 §2). */
export function pedidoEntregable(p: Pick<Pedido, 'estado' | 'estadoEntrega'>): boolean {
  const NO = ['CANCELADO', 'ANULADO']
  return !NO.includes(p.estadoEntrega ?? '') && !NO.includes(p.estado ?? '')
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * Líneas por producto realmente pedido. El botellón se muestra como UNA línea:
 * el pedido guarda la cantidad en la columna Fab (punto) o Dom (domicilio), no
 * en ambas; mostrar las dos invitaba a teclear en la equivocada.
 */
export function lineasEntrega(pedido: Pedido, ahora: CuadrePedido['productosEntregados']): LineaEntrega[] {
  const filas: Array<{ key: EntKey; codigo: string; label: string; pidio: number; ya: number }> = []
  for (const b of BASE.slice(0, 2)) {
    filas.push({ key: b.key, codigo: b.codigo, label: b.label, pidio: n(pedido[b.ped]), ya: n(pedido[b.ent]) })
  }
  const fabPidio = n(pedido.cBotellonFabPed)
  const domPidio = n(pedido.cBotellonDomPed)
  if (fabPidio > 0 || domPidio > 0 || n(pedido.cBotellonFabEnt) > 0 || n(pedido.cBotellonDomEnt) > 0 || n(ahora.cBotellonFabEnt) > 0 || n(ahora.cBotellonDomEnt) > 0) {
    const usaFab = fabPidio > 0 || (domPidio === 0 && (n(pedido.cBotellonFabEnt) > 0 || n(ahora.cBotellonFabEnt) > 0))
    filas.push({
      key: usaFab ? 'cBotellonFabEnt' : 'cBotellonDomEnt',
      codigo: 'BOTELLON',
      label: 'Botellón',
      pidio: fabPidio + domPidio,
      ya: n(pedido.cBotellonFabEnt) + n(pedido.cBotellonDomEnt),
    })
  }
  for (const b of BASE.slice(2)) {
    filas.push({ key: b.key, codigo: b.codigo, label: b.label, pidio: n(pedido[b.ped]), ya: n(pedido[b.ent]) })
  }

  let reserva:ReturnType<typeof pendienteReservado>|null=null
  if(pedido.reservaParcialEmbarque){
    try{
      reserva=pendienteReservado(leerReservaParcial(pedido.reservaParcialEmbarque),pedido.embarqueId??'',(pedido.items??[]).map(i=>({
        id:i.id??'',producto:i.producto,cantPedido:n(i.cantPedido),cantEntrega:n(i.cantEntrega),cantRegaloPedido:n(i.cantRegaloPedido),cantRegaloEntrega:n(i.cantRegaloEntrega),
      })))
    }catch{reserva=[]} // datos sin verificar: no permitir unidades nuevas
  }
  return filas
    .filter((f) => f.pidio > 0 || f.ya > 0 || n(ahora[f.key]) > 0)
    .map((f) => {
      const pendiente = Math.max(0, f.pidio - f.ya)
      const asignada=reserva?Math.min(pendiente,reserva.find(i=>i.producto===f.codigo)?.cantidad??0):pendiente
      const a = Math.max(0, n(ahora[f.key]))
      return {
        key: f.key,
        codigo: f.codigo,
        label: f.label,
        pidio: f.pidio,
        yaEntregado: f.ya,
        pendiente,
        ...(reserva?{asignada}:{}),
        ahora: a,
        falta: Math.max(0, pendiente - a),
        exceso: Math.max(0, a - asignada),
      }
    })
}

/** Estado derivado de las cantidades; la UI ya no pide elegirlo a mano. */
export function derivarEntrega(lineas: LineaEntrega[]): ResultadoEntrega {
  const totalAhora = lineas.reduce((s, l) => s + l.ahora, 0)
  const totalFalta = lineas.reduce((s, l) => s + l.falta, 0)
  const totalExceso = lineas.reduce((s, l) => s + l.exceso, 0)
  const totalPendiente = lineas.reduce((s, l) => s + l.pendiente, 0)

  let estado: EstadoEntrega
  if (totalPendiente === 0) estado = 'COMPLETO'
  else if (totalAhora === 0) estado = 'NO_ENTREGADO'
  else if (totalFalta === 0 && totalExceso === 0) estado = 'COMPLETO'
  else estado = 'PARCIAL'

  return {
    estado,
    totalAhora,
    totalFalta,
    totalExceso,
    hayExceso: totalExceso > 0,
    requiereDecision: estado === 'PARCIAL',
  }
}


/** Gift evidence comes from full PedidoItem, never from paid-unit columns. */
export function regalosRegistrados(pedido: Pedido) {
  return (pedido.items ?? []).filter(i => n(i.cantRegaloPedido) > 0 || n(i.cantRegaloEntrega) > 0)
    .map(i => ({ producto: i.producto, pedido: n(i.cantRegaloPedido), entregado: n(i.cantRegaloEntrega) }))
}

/** Visible delivery history is distinct from the delta command accepted by the server. */
export function estadoEntregaVisible(pedido: Pedido, lineas: LineaEntrega[]): EstadoEntrega {
  const regalos = regalosRegistrados(pedido)
  const totalAcumulado = lineas.reduce((s, l) => s + l.yaEntregado + l.ahora, 0) + regalos.reduce((s, g) => s + g.entregado, 0)
  const falta = lineas.some(l => l.falta > 0 || l.exceso > 0 || l.yaEntregado > l.pidio)
    || regalos.some(g => g.entregado !== g.pedido)
  if (falta) return totalAcumulado > 0 ? 'PARCIAL' : 'NO_ENTREGADO'
  return totalAcumulado > 0 ? 'COMPLETO' : 'NO_ENTREGADO'
}

/** Derive the backend delta command, not the cumulative badge. */
export function comandoEntregaCierre(pedido: Pedido, lineas: LineaEntrega[]): ResultadoEntrega {
  const r = derivarEntrega(lineas)
  const regalos = regalosRegistrados(pedido)
  const regaloPendiente = regalos.some(g => g.entregado !== g.pedido)
  if (r.totalAhora === 0 && (regaloPendiente || (!lineas.length && !regalos.some(g=>g.entregado>0)))) {
    return { ...r, estado: 'NO_ENTREGADO', requiereDecision: false }
  }
  if (r.estado === 'COMPLETO' && regaloPendiente) return { ...r, estado: 'PARCIAL', requiereDecision: true }
  return r
}

/** Opening a closure is not proof of delivery: new quantities start at zero. */
export function cantidadesNuevasIniciales(): CuadrePedido['productosEntregados'] {
  return { cPacaAguaEnt:0, cPacaHieloEnt:0, cBotellonFabEnt:0, cBotellonDomEnt:0, cBolsaAguaEnt:0, cBolsaHieloEnt:0 }
}

/** «Entregó» por defecto: el pendiente de cada línea (entrega completa). */
export function entregaCompleta(pedido: Pedido): CuadrePedido['productosEntregados'] {
  const r: CuadrePedido['productosEntregados'] = {
    cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
  }
  for (const l of lineasEntrega(pedido, r)) r[l.key] = l.asignada ?? l.pendiente
  return r
}

// ─── Dinero ──────────────────────────────────────────────────────────────

export interface ResumenDinero {
  /** Obligación del pedido (no se recalcula por lo entregado: PR-1). */
  valorPedido: number
  yaPagado: number
  /** Dinero nuevo capturado en esta misión. */
  cobrarAhora: number
  saldoPrevio: number
  /** Lo que sigue debiendo el cliente tras esta misión → fiado. */
  queda: number
  esFiado: boolean
  pagadoCompleto: boolean
  /** El cobro supera el saldo previo: el servidor lo rechaza (PAGOS_EXCEDIDOS). */
  excede: boolean
  /** Efectivo físico que debe entregar el repartidor por este pedido. */
  efectivo: number
  /** Cobrado por medios digitales: nace REPORTADO y se verifica después. */
  digitalPorVerificar: number
  /** #1224: lo que el cliente debía de antes en otros pedidos (0 si no debía o el reparto está apagado). */
  deudaAntes: number
  /** #1224: cómo se reparte el cobro nuevo (fiado más antiguo primero). Solo si hay otras deudas y cobro. */
  reparto: RepartoCobroEntrega | null
  /** #1224: lo que el repartidor ya recibió en la calle por esta entrega (registrado en su hoja). */
  recibidoEnRuta: RecibidoEnRuta | null
  /** #1224: efectivo que debe entregar por este pedido = lo recibido en la calle + lo nuevo del cierre. */
  efectivoDebeEntregar: number
}

export interface OpcionesDinero {
  deudas?: DeudasRuta | null
  recibidoEnRuta?: RecibidoEnRuta | null
  /** #447: lo que el pedido ya traía de misiones anteriores (parcial reprogramado). */
  previas?: Partial<CuadrePedido['productosEntregados']> | null
}

const saldoDeuda = (d: { exigible?: number; saldo: number }): number => d.exigible ?? d.saldo

export function resumenDineroPedido(
  pedido: Pick<Pedido, 'total' | 'totalPagado'>,
  pagos: PagoItem[],
  opciones: OpcionesDinero = {},
): ResumenDinero {
  const valorPedido = Number(pedido.total) || 0
  const yaPagado = Number(pedido.totalPagado) || 0
  const validos = pagos.filter((p) => (p.monto || 0) > 0)
  const cobrarAhora = validos.reduce((s, p) => s + p.monto, 0)
  const efectivo = validos.filter((p) => p.metodo === 'EFECTIVO').reduce((s, p) => s + p.monto, 0)
  const saldoPrevio = Math.max(0, valorPedido - yaPagado)
  const deudas = opciones.deudas
  const deudaAntes = deudas
    ? Math.round([...deudas.anteriores, ...deudas.posteriores].reduce((s, d) => s + saldoDeuda(d) * 100, 0)) / 100
    : 0
  // #1224: con otras deudas el servidor reparte el cobro (fiado más antiguo primero) y lo que sobra queda a favor
  // del cliente: el cobro ya no puede «exceder». A este pedido llega solo su parte.
  const reparto = deudas && deudaAntes > 0 && cobrarAhora > 0 ? repartirCobroEntrega(deudas, saldoPrevio, cobrarAhora) : null
  const alPedido = reparto ? reparto.alPedido : cobrarAhora
  const excede = !reparto && cobrarAhora > saldoPrevio + 0.01
  const queda = Math.max(0, saldoPrevio - alPedido)
  const recibidoEnRuta = opciones.recibidoEnRuta && opciones.recibidoEnRuta.total > 0 ? opciones.recibidoEnRuta : null
  return {
    valorPedido,
    yaPagado,
    cobrarAhora,
    saldoPrevio,
    queda,
    esFiado: queda > 0.01,
    pagadoCompleto: queda <= 0.01,
    excede,
    efectivo,
    digitalPorVerificar: validos.filter(p => ['NEQUI','TRANSFERENCIA','DAVIPLATA'].includes(p.metodo)).reduce((sum,p)=>sum+p.monto,0),
    deudaAntes,
    reparto,
    recibidoEnRuta,
    efectivoDebeEntregar: Math.round((efectivo + (recibidoEnRuta?.efectivo ?? 0)) * 100) / 100,
  }
}

/**
 * #437: lo entregado del pedido EN ESTA MISIÓN al terminar este cierre = lo que ya tenía (incluido lo que el
 * repartidor entregó en la calle) + lo de ahora. Es lo que el servidor concilia; sin esto la pantalla pedía justificar
 * unidades que no faltaban. #447: menos lo que traía de misiones anteriores (`previas`), que ya salió en otro viaje.
 */
export function entregadoAcumulado(
  pedido: Pick<Pedido, 'cPacaAguaEnt' | 'cPacaHieloEnt' | 'cBotellonFabEnt' | 'cBotellonDomEnt' | 'cBolsaAguaEnt' | 'cBolsaHieloEnt'>,
  ahora: CuadrePedido['productosEntregados'],
  previas?: Partial<CuadrePedido['productosEntregados']> | null,
): CuadrePedido['productosEntregados'] {
  const k = ['cPacaAguaEnt', 'cPacaHieloEnt', 'cBotellonFabEnt', 'cBotellonDomEnt', 'cBolsaAguaEnt', 'cBolsaHieloEnt'] as const
  return Object.fromEntries(k.map((c) => [c,
    Math.max(0, (Number(pedido[c]) || 0) - (Number(previas?.[c]) || 0)) + (Number(ahora[c]) || 0)])) as CuadrePedido['productosEntregados']
}

/** Same accumulated paid units at original and proposed prices; no obligation-total comparison. */
export function compararPrecioEntregado(pedido: Pedido, cuadre: CuadrePedido) {
  const cantidades = entregadoAcumulado(pedido, cuadre.productosEntregados)
  const filas: Array<[number, number, number]> = [
    [cantidades.cPacaAguaEnt, cuadre.preciosReales.pacaAgua, pedido.precioPacaAgua],
    [cantidades.cPacaHieloEnt, cuadre.preciosReales.pacaHielo, pedido.precioPacaHielo],
    [cantidades.cBotellonFabEnt, cuadre.preciosReales.botellonFab, pedido.precioBotellonFab],
    [cantidades.cBotellonDomEnt, cuadre.preciosReales.botellonDom, pedido.precioBotellonDom],
    [cantidades.cBolsaAguaEnt, cuadre.preciosReales.bolsaAgua, pedido.precioBolsaAgua],
    [cantidades.cBolsaHieloEnt, cuadre.preciosReales.bolsaHielo, pedido.precioBolsaHielo],
  ]
  const totalActual = filas.reduce((s,[q,c])=>s+importeLineaCentavos(c,q),0)/100
  const totalOriginal = filas.reduce((s,[q, ,o])=>s+importeLineaCentavos(o,q),0)/100
  return { totalActual, totalOriginal, porcentaje: totalOriginal > 0 ? Math.abs((totalActual - totalOriginal) * 100 / totalOriginal) : 0 }
}

/**
 * #447 (QA ronda 4, R4.2): una entrega parcial en la calle suelta el pedido del embarque, que ya no sale en el cierre.
 * Sus unidades sí salieron del vehículo: se suman a lo entregado de la conciliación (igual que el servidor).
 */
export function sumarSoltados(
  entregado: { PACA_AGUA: number; PACA_HIELO: number; BOTELLON: number; BOLSA_AGUA: number; BOLSA_HIELO: number },
  soltados: Partial<CuadrePedido['productosEntregados']> | null | undefined,
): void {
  if (!soltados) return
  const n = (c: keyof CuadrePedido['productosEntregados']) => Number(soltados[c]) || 0
  entregado.PACA_AGUA += n('cPacaAguaEnt')
  entregado.PACA_HIELO += n('cPacaHieloEnt')
  entregado.BOTELLON += n('cBotellonFabEnt') + n('cBotellonDomEnt')
  entregado.BOLSA_AGUA += n('cBolsaAguaEnt')
  entregado.BOLSA_HIELO += n('cBolsaHieloEnt')
}

/**
 * #437: lo vendido de un pedido (valor de lo entregado, también lo de la calle) y lo que queda como fiado tras el
 * cierre: lo entregado menos lo ya pagado (prepago, cobros en la calle) menos la parte del cobro de ahora que le toca
 * a este pedido (con otras deudas, el cobro va primero al fiado más antiguo).
 */
export function ingresosPedidoCierre(pedido: Pedido, cuadre: CuadrePedido, opciones: OpcionesDinero = {}): { vendido: number; fiado: number } {
  // #447: vendido es lo de esta misión; el fiado es todo lo entregado del pedido que sigue sin pagar.
  const vendido = Math.round(calcularTotalEntregado({ ...cuadre, productosEntregados: entregadoAcumulado(pedido, cuadre.productosEntregados, opciones.previas) }) * 100) / 100
  const entregadoTotal = opciones.previas
    ? calcularTotalEntregado({ ...cuadre, productosEntregados: entregadoAcumulado(pedido, cuadre.productosEntregados) })
    : vendido
  const dinero = resumenDineroPedido(pedido, cuadre.pagos, opciones)
  const alPedido = dinero.reparto ? dinero.reparto.alPedido : dinero.cobrarAhora
  return { vendido, fiado: Math.max(0, Math.round((entregadoTotal - dinero.yaPagado - alPedido) * 100) / 100) }
}

/** #437: efectivo que debió entregar. `baseDinero` llega de la API como texto: sumarlo sin convertir lo concatenaba. */
export function debeEntregarEnEfectivo(efectivo: number, gastos: number, baseDinero: unknown): number {
  return efectivo - gastos + (Number(baseDinero) || 0)
}

/**
 * #1224: el atajo «Cobrar el saldo» solo aparece si no hay otras deudas y la hoja del repartidor no registró
 * dinero por este pedido: con dinero de la hoja, un clic contaría como nuevo un cobro que ya está en caja.
 */
export function puedeCobrarSaldo(dinero: Pick<ResumenDinero, 'deudaAntes' | 'recibidoEnRuta' | 'saldoPrevio' | 'cobrarAhora'>): boolean {
  return dinero.deudaAntes === 0 && !dinero.recibidoEnRuta && dinero.saldoPrevio - dinero.cobrarAhora > 0.01
}

/** #1224: lo recibido en el embarque = cobros del cierre + lo que la hoja ya registró (igual que el cuadre de caja). */
export function totalRecibidoConRuta(totalCobrado: number, porMetodoRuta?: Record<string, number> | null): number {
  const ruta = Object.values(porMetodoRuta ?? {}).reduce((s, v) => s + Math.round((Number(v) || 0) * 100), 0)
  return (Math.round(totalCobrado * 100) + ruta) / 100
}

// ─── Conciliación ────────────────────────────────────────────────────────

export type StockPorProducto = Record<'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO', number>

export interface ResultadoConciliacion {
  /** cargadas − entregadas − devueltas − cambios − rotas (>0 falta, <0 sobra). */
  porProducto: StockPorProducto
  totalFaltantes: number
  totalSobrantes: number
  /** Misma definición que el servidor: faltantes + sobrantes (valor absoluto). */
  total: number
}

const PRODUCTOS: Array<keyof StockPorProducto> = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']

export function conciliar(
  carga: StockPorProducto,
  entregado: StockPorProducto,
  retornos: Record<string, Partial<ProductoRetorno>>,
): ResultadoConciliacion {
  const porProducto = {} as StockPorProducto
  let totalFaltantes = 0
  let totalSobrantes = 0
  for (const p of PRODUCTOS) {
    const r = retornos[p] ?? {}
    const disc = n(carga[p]) - n(entregado[p]) - n(r.devueltas) - n(r.cambios) - n(r.rotas)
    porProducto[p] = disc
    totalFaltantes += Math.max(0, disc)
    totalSobrantes += Math.max(0, -disc)
  }
  return { porProducto, totalFaltantes, totalSobrantes, total: totalFaltantes + totalSobrantes }
}

// ─── Preview ─────────────────────────────────────────────────────────────

export interface ClasificacionPreview {
  tipo: 'rechazo' | 'red' | 'sesion'
  mensaje?: string
}

/**
 * Un 4xx del preview es el backend diciendo «esto no se puede cerrar así»
 * (regla de negocio): se muestra y bloquea. Solo la falta de red o un 5xx
 * justifican el «estimado local» (D7: el preview no es gate duro ante fallas
 * de infraestructura, pero sí ante un rechazo explícito).
 */
export function clasificarErrorPreview(status: number | null, mensaje?: string): ClasificacionPreview {
  if (status === 401 || status === 403) return { tipo: 'sesion' }
  if (status !== null && status >= 400 && status < 500 && status !== 429 && status !== 408) {
    return { tipo: 'rechazo', mensaje: mensaje?.trim() || 'El servidor rechazó el cierre. Revisa los pedidos y vuelve a intentar.' }
  }
  return { tipo: 'red' }
}

// ─── Venta libre ─────────────────────────────────────────────────────────

export const CONSUMIDOR_FINAL_ID = 'CONSUMIDOR_FINAL'

export type PreciosVentaLibre = Partial<Record<'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO', number>>

export function unidadesVentaLibre(v: VentaLibre): number {
  return v.cPacaAgua + v.cPacaHielo + v.cBotellonFab + v.cBotellonDom + v.cBolsaAgua + v.cBolsaHielo
}

/**
 * #447 (QA ronda 3, C3.2b): el precio de una venta libre depende de la cantidad (volumen) y del cliente (precios
 * especiales); el servidor lo resuelve al guardar con `resolverPreciosPedido(…, 'DOMICILIO', cliente)`. La pantalla
 * pide el mismo cálculo a `/api/precios/resolver` por cada venta libre. Venta al paso: sin cliente, como el servidor.
 */
export function pedidoPrecioVentaLibre(v: VentaLibre): { items: Array<{ codigo: keyof PreciosVentaLibre; cantidad: number }>; canal: 'DOMICILIO'; clienteId?: string; negocioId?: string } | null {
  const items = ([
    ['PACA_AGUA', v.cPacaAgua], ['PACA_HIELO', v.cPacaHielo], ['BOTELLON', v.cBotellonFab + v.cBotellonDom],
    ['BOLSA_AGUA', v.cBolsaAgua], ['BOLSA_HIELO', v.cBolsaHielo],
  ] as Array<[keyof PreciosVentaLibre, number]>)
    .filter(([, n]) => (Number(n) || 0) > 0)
    .map(([codigo, cantidad]) => ({ codigo, cantidad: Number(cantidad) }))
  if (items.length === 0) return null
  const anonima = v.anonima || v.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID || !v.clienteId
  return { items, canal: 'DOMICILIO', ...(anonima ? {} : { clienteId: v.clienteId, ...(v.negocioId ? { negocioId: v.negocioId } : {}) }) }
}

/** Respuesta de `/api/precios/resolver` (modo lote) → precios por producto para la fila y el cuadre. */
export function preciosDesdeResolver(precios: Record<string, { precio: number | string; origen?: string } | undefined> | null | undefined): PreciosVentaLibre {
  const out: PreciosVentaLibre = {}
  for (const [codigo, r] of Object.entries(precios ?? {})) {
    const n = Number(r?.precio)
    if (r && Number.isFinite(n) && n > 0) out[codigo as keyof PreciosVentaLibre] = n
  }
  return out
}

/** Total con los precios que resolverá el servidor (o el estimado mientras llegan). */
export function totalVentaLibre(v: VentaLibre, precios: PreciosVentaLibre): number {
  const p = (c: keyof PreciosVentaLibre) => precios[c] ?? 0
  if(v.preciosAdicionalEsperados!==undefined) return [
    [p('PACA_AGUA'),v.cPacaAgua],[p('PACA_HIELO'),v.cPacaHielo], [p('BOTELLON'),v.cBotellonFab+v.cBotellonDom],
    [p('BOLSA_AGUA'),v.cBolsaAgua],[p('BOLSA_HIELO'),v.cBolsaHielo],
  ].reduce((s,[precio,cantidad])=>s+importeLineaCentavos(precio,cantidad),0)/100
  return (
    v.cPacaAgua * p('PACA_AGUA') +
    v.cPacaHielo * p('PACA_HIELO') +
    (v.cBotellonFab + v.cBotellonDom) * p('BOTELLON') +
    v.cBolsaAgua * p('BOLSA_AGUA') +
    v.cBolsaHielo * p('BOLSA_HIELO')
  )
}

/**
 * #437 (QA ronda 2, C3.2b): lo vendido y lo fiado de una venta libre en el cuadre. Usa el
 * mismo precio que muestra la fila de la venta libre; si falta el precio de algún producto
 * vendido (cierre V1 o precios sin cargar) usa el `respaldo` de siempre. Nunca queda por
 * debajo de lo ya cobrado.
 */
export function ingresosVentaLibreCierre(v: VentaLibre, precios: PreciosVentaLibre, respaldo: number): { vendido: number; fiado: number } {
  const cantidades: Array<[keyof PreciosVentaLibre, number]> = [
    ['PACA_AGUA', v.cPacaAgua], ['PACA_HIELO', v.cPacaHielo], ['BOTELLON', v.cBotellonFab + v.cBotellonDom],
    ['BOLSA_AGUA', v.cBolsaAgua], ['BOLSA_HIELO', v.cBolsaHielo],
  ]
  const conPrecio = cantidades.every(([c, n]) => n <= 0 || (precios[c] ?? 0) > 0)
  const total = conPrecio ? totalVentaLibre(v, precios) : respaldo
  const pagado = v.pagos.reduce((s, p) => s + (Number(p.monto) || 0), 0)
  return { vendido: Math.max(total, pagado), fiado: Math.max(0, total - pagado) }
}

/** Motivos que impiden registrar la venta libre; vacío = válida. */
export function validarVentaLibre(v: VentaLibre, total: number): string[] {
  const motivos: string[] = []
  const pagado = v.pagos.reduce((s, p) => s + (p.monto || 0), 0)
  const unidades = unidadesVentaLibre(v)
  const errorFecha = errorDeclaracionFechaVentaLibre(v.fechaDeclaradaVenta)
  if (errorFecha) motivos.push(errorFecha)

  if (!v.clienteId || v.seleccionClientePendiente) motivos.push('Selecciona el cliente o cancela la búsqueda.')
  if (unidades === 0) {
    motivos.push(pagado > 0 ? 'Registraste un pago sin productos: agrega los productos o quita el pago.' : 'La venta no tiene productos.')
    return motivos
  }
  if (total > 0 && pagado > total + 0.01) {
    motivos.push(`El pago (${pagado}) excede el total de la venta (${total}).`)
  }
  const saldo = total - pagado
  if ((v.anonima || v.clienteId === CONSUMIDOR_FINAL_ID) && saldo > 0.01) {
    motivos.push('La venta al paso exige pago completo: sin cliente no hay a quién cobrarle después.')
  }
  if (v.clienteBloqueado && saldo > 0.01) {
    motivos.push('El cliente está bloqueado: no se puede dejar saldo a su cargo sin una excepción de crédito autorizada.')
  }
  return motivos
}

// ─── Observaciones del cierre ────────────────────────────────────────────

/**
 * Hecho «el cliente ya no quiere el resto»: sin operación económica todavía
 * (#451), queda escrito en las observaciones del cierre para que la oficina lo
 * resuelva. No cambia cantidades ni totales.
 */
export function notaReduccionPendiente(pedidos: Pedido[], cuadres: Record<string, CuadrePedido>): string {
  const lineas: string[] = []
  for (const pedido of pedidos) {
    const c = cuadres[pedido.id]
    if (c?.decisionPendiente !== 'NO_QUIERE_RESTO') continue
    const r = derivarEntrega(lineasEntrega(pedido, c.productosEntregados))
    if (r.totalFalta > 0) {
      lineas.push(`Pedido #${pedido.numero}: el cliente dijo que no quiere las ${r.totalFalta} unidad(es) restantes. Pendiente de autorización en oficina; el total no cambió.`)
    }
  }
  return lineas.join('\n')
}

/** Sustitución tal como la devuelve `GET /api/embarques/[id]/sustituciones` (#446). */
export interface SustitucionCierre {
  id: string
  pedidoId: string | null
  clienteId: string | null
  movimientoEntrega: { producto: string; cantidad: number }
  movimientoRecepcion?: { metadata?: { motivoDetalle?: string } | null } | null
  cliente?: { nombre: string; apellido?: string | null } | null
  pedido?: { numero: number } | null
}

/** «Cambios» del cierre V2 = Σ unidades de reemplazo entregadas, por producto. */
export function cambiosPorProducto(sustituciones: SustitucionCierre[]): Record<string, number> {
  const r: Record<string, number> = {}
  for (const s of sustituciones) {
    r[s.movimientoEntrega.producto] = (r[s.movimientoEntrega.producto] ?? 0) + s.movimientoEntrega.cantidad
  }
  return r
}

/** A quién se le hizo el cambio, en palabras para el usuario. */
export function destinoDeCambio(s: SustitucionCierre): string {
  if (s.pedido) return `Pedido #${s.pedido.numero}`
  if (s.cliente) return `${s.cliente.nombre}${s.cliente.apellido ? ` ${s.cliente.apellido}` : ''} (sin pedido en la ruta)`
  return 'Sin destino registrado'
}
