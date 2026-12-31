import { leerReservaParcial, exigirEntregaProductoReservada, ReservaParcialError } from './reserva-parcial.service'
import { importeEntregaCentavos } from '@/shared/domain/unit-price'
import { registrarEntregaExigible, type LineaEntregada } from '@/lib/entregas-exigibles-db'
/**
 * ProcesarPedido Domain Service.
 *
 * FIX F4.10-a: extrae la lógica de procesamiento de UN pedido individual
 * durante el cierre de embarque. Antes: ~119 líneas inline en
 * CerrarEmbarqueUseCase.procesarPedido(). Ahora: service dedicado
 * con responsabilidades claras.
 *
 * Responsabilidades:
 * - Procesar pedido ENTREGADO (actualizar cantidades, precios, factura)
 * - Procesar pedido PARCIAL (acumula lo entregado sobre el MISMO pedido,
 *   queda PENDIENTE y replanificable — PR-1 retiró la creación de pedido
 *   hijo, ver comentario al final del archivo)
 * - Procesar pedido NO_ENTREGADO (reasignar a nuevo embarque o dejar pendiente)
 * - Actualizar PedidoItems
 * - Loggear cambios de precio en historial
 *
 * Dependencias:
 * - `calcularEstadoPago` (lib/pedido-utils) — calcular estado de pago
 * - `getNextNumero` (lib/sequence) — generar número para pedido hijo
 * - `logPrecioCierre` interno — crear historial.PRECIO_CIERRE
 *
 * NO tiene dependencias de Prisma — recibe el `client` (TxOrPrisma)
 * como parámetro. Esto permite que el llamador (use case) decida si
 * corre dentro o fuera de una tx.
 */

import { EstadoEmbarque } from '@prisma/client'
import { calcularEstadoPago } from '@/lib/pedido-utils'
import { datosConfirmacionInicial, leerMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'
import { aplicarEntregaConObligacion, type EntregaAValidar } from '@/lib/obligacion-guard'
import type { CerrarEmbarqueInput } from '../../application/dto'
import type { MetodoPago, Prisma } from '@prisma/client'
import { aplicarCobroEntregaFifo } from '@/lib/cobro-entrega-fifo'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import type { LineaCobroFiado } from '@/lib/fiados-cobro'
import { fijarUsuarioDeCambio } from '@/lib/usuario-transaccion'
import { registrarAcumuladoAlSalir } from '@/lib/entregado-misiones-anteriores'

// Tipo del cliente (Tx o Prisma global)
// Reutilizamos la misma técnica que el use case
type TxOrPrisma = {
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>
  [model: string]: unknown
}

export interface PedidoRawInput {
  id: string
  numero: number
  clienteId: string
  // FIX BAMBU-LOG-004: necesarios para que el pedido hijo (faltante)
  // herede negocioId y el snapshot de dirección del padre — ver
  // crearPedidoHijo() más abajo. Ya vienen en el `findMany` sin `select`
  // de CerrarEmbarqueUseCase.fetchPedidosForEmbarque (trae todas las
  // columnas escalares), solo faltaba declararlos en este tipo.
  negocioId: string | null
  direccionEntrega: string | null
  barrioEntrega: string | null
  embarqueId: string | null
  // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001 §0: embarque en el que se originó el
  // pedido (venta en ruta). Inmutable ante reasignaciones. Usado por el cierre
  // para conciliar el `Pago` en el embarque correcto.
  embarqueOrigenId: string | null
  estadoEntrega: string
  entregadoAt?: Date | null
  estado: string
  tipo: string
  canal: string
  origen: string
  precioPacaAgua: number | { toNumber: () => number }
  precioPacaHielo: number | { toNumber: () => number }
  precioBotellonFab: number | { toNumber: () => number }
  precioBotellonDom: number | { toNumber: () => number }
  precioBolsaAgua: number | { toNumber: () => number }
  precioBolsaHielo: number | { toNumber: () => number }
  cPacaAguaPed: number
  cPacaHieloPed: number
  cBotellonFabPed: number
  cBotellonDomPed: number
  cBolsaAguaPed: number
  cBolsaHieloPed: number
  cPacaAguaEnt: number
  cPacaHieloEnt: number
  cBotellonFabEnt: number
  cBotellonDomEnt: number
  cBolsaAguaEnt: number
  cBolsaHieloEnt: number
  total: number | { toNumber: () => number }
  totalPagado: number | { toNumber: () => number }
  obs: string | null
  createdById: string | null
  reservaParcialEmbarque?: unknown
  items: Array<{ id?: string; producto: string; cantPedido?: number; cantEntrega?: number; cantRegaloPedido?: number; cantRegaloEntrega?: number }>
  factura: { id: string } | null
}

export interface PreciosPedido {
  pacaAgua: number
  pacaHielo: number
  botellonFab: number
  botellonDom: number
  bolsaAgua: number
  bolsaHielo: number
}

export interface ProductosEntregados {
  cPacaAguaEnt: number
  cPacaHieloEnt: number
  cBotellonFabEnt: number
  cBotellonDomEnt: number
  cBolsaAguaEnt: number
  cBolsaHieloEnt: number
}

export interface ResultadoProcesarPedido {
  totalReal: number
  estado: 'ENTREGADO' | 'NO_ENTREGADO' | 'EN_RUTA'  // EN_RUTA = reasignado
}

function toNumber(value: number | { toNumber: () => number } | null | undefined): number {
  if (value === null || value === undefined) return 0
  return typeof value === 'number' ? value : value.toNumber()
}

// N2, guard I-11 (docs/pedidos/AGUA_BAMBU_N2_ALS_v2.0.md §3.4bis): traduce las
// columnas legacy per-producto (cXPed/cXEnt) al shape genérico que espera el
// guard compartido con EntregarPedidoUseCase. `BOTELLON` suma Fab+Dom porque
// `ObligacionPendiente.producto` es un único código genérico, sin distinguir
// canal de entrega (eso lo captura `Actividad.modo`, no el producto).
function construirEntregasAValidar(pedido: PedidoRawInput, entProd: ProductosEntregados): EntregaAValidar[] {
  return [
    { producto: 'PACA_AGUA', cantPedido: pedido.cPacaAguaPed, cantEntregaActual: pedido.cPacaAguaEnt, cantidadAEntregar: entProd.cPacaAguaEnt || 0 },
    { producto: 'PACA_HIELO', cantPedido: pedido.cPacaHieloPed, cantEntregaActual: pedido.cPacaHieloEnt, cantidadAEntregar: entProd.cPacaHieloEnt || 0 },
    {
      producto: 'BOTELLON',
      cantPedido: pedido.cBotellonFabPed + pedido.cBotellonDomPed,
      cantEntregaActual: pedido.cBotellonFabEnt + pedido.cBotellonDomEnt,
      cantidadAEntregar: (entProd.cBotellonFabEnt || 0) + (entProd.cBotellonDomEnt || 0),
    },
    { producto: 'BOLSA_AGUA', cantPedido: pedido.cBolsaAguaPed, cantEntregaActual: pedido.cBolsaAguaEnt, cantidadAEntregar: entProd.cBolsaAguaEnt || 0 },
    { producto: 'BOLSA_HIELO', cantPedido: pedido.cBolsaHieloPed, cantEntregaActual: pedido.cBolsaHieloEnt, cantidadAEntregar: entProd.cBolsaHieloEnt || 0 },
  ].filter((e) => e.cantidadAEntregar > 0)
}

/**
 * B-12: acumulado final por producto (lo ya entregado + lo de este cierre).
 * BOTELLON agrega Fab+Dom: el pedido tiene un único ítem BOTELLON y las
 * columnas legacy se reparten por canal (ver `Pedido.toLegacyFields`).
 */
function acumuladoPorProducto(pedido: PedidoRawInput, entProd: ProductosEntregados) {
  return [
    { producto: 'PACA_AGUA', pedido: pedido.cPacaAguaPed || 0, acum: (pedido.cPacaAguaEnt || 0) + (entProd.cPacaAguaEnt || 0) },
    { producto: 'PACA_HIELO', pedido: pedido.cPacaHieloPed || 0, acum: (pedido.cPacaHieloEnt || 0) + (entProd.cPacaHieloEnt || 0) },
    {
      producto: 'BOTELLON',
      pedido: (pedido.cBotellonFabPed || 0) + (pedido.cBotellonDomPed || 0),
      acum:
        (pedido.cBotellonFabEnt || 0) + (pedido.cBotellonDomEnt || 0) +
        (entProd.cBotellonFabEnt || 0) + (entProd.cBotellonDomEnt || 0),
    },
    { producto: 'BOLSA_AGUA', pedido: pedido.cBolsaAguaPed || 0, acum: (pedido.cBolsaAguaEnt || 0) + (entProd.cBolsaAguaEnt || 0) },
    { producto: 'BOLSA_HIELO', pedido: pedido.cBolsaHieloPed || 0, acum: (pedido.cBolsaHieloEnt || 0) + (entProd.cBolsaHieloEnt || 0) },
  ]
}

/**
 * B-12: invariante de `COMPLETO` — para todo producto, 0 ≤ acumulado = pedido.
 * - acumulado > pedido → `ENTREGA_EXCEDE_PEDIDO` (misma señal que la rama PARCIAL).
 * - acumulado < pedido → `ENTREGA_INCOMPLETA`: no se fuerza `ENTREGADO`; el
 *   remanente se gestiona con el flujo PARCIAL aprobado.
 * Un pedido ya totalmente entregado con delta cero cumple la invariante y no se
 * degrada ni se reescribe su cumplimiento.
 */
function validarEntregaCompleta(pedido: PedidoRawInput, entProd: ProductosEntregados): void {
  const filas = acumuladoPorProducto(pedido, entProd)
  const exceso = filas.find((f) => f.acum > f.pedido)
  if (exceso) {
    throw new Error(
      `ENTREGA_EXCEDE_PEDIDO: la entrega acumulada supera lo pedido en #${pedido.numero} (${exceso.producto} ${exceso.acum}/${exceso.pedido})`,
    )
  }
  const faltantes = filas.filter((f) => f.acum < f.pedido)
  if (pedido.items.some(i => (i.cantRegaloEntrega ?? 0) < (i.cantRegaloPedido ?? 0))) {
    throw new Error(`REGALO_DESGLOSE_REQUERIDO: el pedido #${pedido.numero} aún tiene regalos pendientes. Registre su entrega con el desglose de unidades con precio y de regalo desde Pedidos antes de declararlo completo.`)
  }
  if (faltantes.length > 0) {
    const detalle = faltantes.map((f) => `${f.producto} ${f.acum}/${f.pedido}`).join(', ')
    throw new Error(
      `ENTREGA_INCOMPLETA: el pedido #${pedido.numero} no está completo (${detalle}). Registre una entrega PARCIAL o ajuste las cantidades.`,
    )
  }
}

/** #1335: las mismas líneas y el mismo redondeo para el hecho exigible y el valor de la misión. */
function preciosCongelados(pedido: PedidoRawInput): PreciosPedido {
  return { pacaAgua: toNumber(pedido.precioPacaAgua), pacaHielo: toNumber(pedido.precioPacaHielo),
    botellonFab: toNumber(pedido.precioBotellonFab), botellonDom: toNumber(pedido.precioBotellonDom),
    bolsaAgua: toNumber(pedido.precioBolsaAgua), bolsaHielo: toNumber(pedido.precioBolsaHielo) }
}
function lineasEntregaCierre(precios: PreciosPedido, pedido: PedidoRawInput, entrega: ProductosEntregados): LineaEntregada[] {
  const filas: Array<[string, number, number, number]> = [
    ['PACA_AGUA', precios.pacaAgua, entrega.cPacaAguaEnt || 0, pedido.cPacaAguaEnt || 0],
    ['PACA_HIELO', precios.pacaHielo, entrega.cPacaHieloEnt || 0, pedido.cPacaHieloEnt || 0],
    ['BOTELLON', precios.botellonFab, entrega.cBotellonFabEnt || 0, pedido.cBotellonFabEnt || 0],
    ['BOTELLON', precios.botellonDom, entrega.cBotellonDomEnt || 0, pedido.cBotellonDomEnt || 0],
    ['BOLSA_AGUA', precios.bolsaAgua, entrega.cBolsaAguaEnt || 0, pedido.cBolsaAguaEnt || 0],
    ['BOLSA_HIELO', precios.bolsaHielo, entrega.cBolsaHieloEnt || 0, pedido.cBolsaHieloEnt || 0],
  ]
  return filas.filter(([, , cantidad]) => cantidad > 0).map(([producto, precioUnitario, cantidad, cantidadPrevia]) => ({
    producto, cantidad, precioCents: Math.round(precioUnitario * 100), precioUnitario, cantidadPrevia,
  }))
}
function valorEntregaCierre(precios: PreciosPedido, pedido: PedidoRawInput, entrega: ProductosEntregados): number {
  return lineasEntregaCierre(precios, pedido, entrega).reduce((sum, l) => sum + importeEntregaCentavos(l.precioUnitario ?? 0, l.cantidad, l.cantidadPrevia ?? 0), 0) / 100
}

/** Delta físico entregado por un pedido en el cierre (PR-1C). */
export interface EntregaDelCierre {
  pedidoId: string
  producto: string
  cantidad: number
}

/**
 * #1224: cobro registrado al cerrar el embarque. Con reparto activo el dinero va primero al fiado más antiguo del
 * cliente (igual que en la hoja del repartidor y en la oficina) y cada abono queda a nombre del repartidor y del
 * embarque. Sin este contexto el cierre cobra solo el pedido, como antes.
 */
export interface CobroCierreContexto {
  embarqueId: string
  recibidoPorId: string | null
  pedidosBloqueados: ReadonlySet<string>
  titularesPorPedido: ReadonlyMap<string, string>
}

type PagoCuadre = CerrarEmbarqueInput['pedidos'][number]['pagos'][number]

export class ProcesarPedidoService {
  /**
   * Procesa un pedido individual según su estado de entrega:
   * - ENTREGADO: actualiza cantidades, precios, factura
   * - PARCIAL: idem ENTREGADO + crea pedido hijo con faltantes
   * - NO_ENTREGADO: reasigna a nuevo embarque o desasigna
   *
   * @returns totalReal (monto real del pedido, 0 si NO_ENTREGADO)
   */
  async execute(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    cuadre: CerrarEmbarqueInput['pedidos'][number],
    userRole: string | undefined,
    userId: string | undefined,
    // PR-1: la rama PARCIAL ya no crea pedido hijo. El param se conserva por
    // compatibilidad posicional con el call site; siempre queda vacío.
    _pedidosHijosCreados: Array<{ id: string; numero: number }>,
    pedidosActualizados: Array<{ id: string; estado: string }>,
    // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: lista ya resuelta (el use case la lee
    // una vez, no una por pedido dentro del lock del cierre). Fallback al default.
    metodosRequieren?: string[],
    // PR-1C: deltas físicos que ESTE cierre aplica (producto entregado ahora, no
    // acumulado). Los lee el caso de uso para conciliar y escribir el ledger sin
    // volver a mirar el acumulado histórico del pedido.
    entregasDelCierre?: EntregaDelCierre[],
    cobroCierre?: CobroCierreContexto,
  ): Promise<number> {
    // #1224: otro pedido del mismo cliente en este cierre pudo haber recibido un abono del reparto (va al fiado más
    // antiguo). La foto de `pedidosRaw` ya no sirve para el dinero: se relee bajo el candado.
    if (cobroCierre) pedido = await this.releerDinero(client, pedido)
    // #1222 fase 2: los pagos de este cierre quedan registrados por quien lo cierra (lo pone la base).
    await fijarUsuarioDeCambio(client, userId)
    const entProd = cuadre.productosEntregados ?? {
      cPacaAguaEnt: 0,
      cPacaHieloEnt: 0,
      cBotellonFabEnt: 0,
      cBotellonDomEnt: 0,
      cBolsaAguaEnt: 0,
      cBolsaHieloEnt: 0,
    }

    // NO_ENTREGADO case
    if (cuadre.entregado === 'NO_ENTREGADO') {
      return this.procesarNoEntregado(client, pedido, cuadre, pedidosActualizados, userId)
    }

    // El cuadre legado no captura cuántas de las unidades de la línea son
    // gratuitas. No interpretar un número físico como cantidad con precio.
    // La entrega desglosada existe en Pedidos; un cierre con delta cero sigue
    // conciliando ese hecho, sin obligar a registrar de nuevo la entrega.
    const deltas = construirEntregasAValidar(pedido, entProd)
    const reserva = leerReservaParcial(pedido.reservaParcialEmbarque)
    if (reserva) {
      if (!pedido.embarqueId || pedido.items.some(i => !i.id || i.cantPedido === undefined || i.cantEntrega === undefined))
        throw new ReservaParcialError('RESERVA_OBSOLETA')
      exigirEntregaProductoReservada(reserva, pedido.embarqueId, pedido.items.map(i => ({
        id: i.id!, producto: i.producto, cantPedido: i.cantPedido!, cantEntrega: i.cantEntrega!,
        cantRegaloPedido: i.cantRegaloPedido ?? 0, cantRegaloEntrega: i.cantRegaloEntrega ?? 0,
      })), deltas.map(d => ({ producto: d.producto, cantidad: d.cantidadAEntregar, regalo: 0 })))
    }
    if (deltas.some(e => pedido.items.some(i => i.producto === e.producto && (i.cantRegaloPedido ?? 0) > 0))) {
      throw new Error(`REGALO_DESGLOSE_REQUERIDO: el pedido #${pedido.numero} tiene unidades de regalo. Registre su entrega desglosada desde Pedidos y vuelva al cierre; no se aplicó este cuadre.`)
    }

    // B-12 (AB-ALS-EMB-2026-10-13, Adenda v1.2 §4): `COMPLETO` exige que la
    // cantidad ACUMULADA por producto iguale lo pedido. Se valida ANTES de
    // cualquier escritura (obligación pendiente, pedido, pagos, factura): el
    // rechazo aborta la transacción del cierre sin dejar efectos parciales.
    if (cuadre.entregado === 'COMPLETO') {
      validarEntregaCompleta(pedido, entProd)
    }

    // Reconexión N2 (I-11, AGUA_BAMBU_N2_ALS_v2.0.md §3.4bis): la porción de
    // esta entrega (PARCIAL o COMPLETO) que cae en zona reservada por una
    // ObligacionPendiente ABIERTA se aplica a su cumplimiento (acotada a su
    // pendiente real) en vez de rechazarse — evita doble cumplimiento físico
    // sin bloquear el cumplimiento legítimo del remanente gestionado.
    // `client` acá es `TxOrPrisma` (tipado laxo por diseño del service, ver
    // comentario del tipo arriba); el modelo real sigue siendo el mismo
    // Prisma.TransactionClient que usa el resto del cierre, así que el cast
    // es seguro.
    await aplicarEntregaConObligacion(
      client as unknown as Parameters<typeof aplicarEntregaConObligacion>[0],
      pedido.id,
      construirEntregasAValidar(pedido, entProd),
      userId,
    )
    if (entregasDelCierre) {
      for (const e of construirEntregasAValidar(pedido, entProd)) {
        if (e.cantidadAEntregar > 0) {
          entregasDelCierre.push({ pedidoId: pedido.id, producto: e.producto, cantidad: e.cantidadAEntregar })
        }
      }
    }

    // #1335: un único hecho por el delta físico nuevo de esta misión, tanto
    // COMPLETO como PARCIAL. El flag del registrador #656 no cambia.
    // Cero unidades nuevas (por ejemplo ya entregado en Mi Ruta) no escribe
    // otro hecho ni mueve la fecha histórica. Toda la operación sigue en la tx.
    const preciosOriginales = preciosCongelados(pedido)
    const lineasCierre = lineasEntregaCierre(preciosOriginales, pedido, entProd)
    const fechaEntregaCierre = lineasCierre.length > 0 ? new Date() : null
    if (fechaEntregaCierre) {
      if (!pedido.embarqueId) throw new Error('ENTREGA_SIN_EMBARQUE')
      await registrarEntregaExigible(client as unknown as Parameters<typeof registrarEntregaExigible>[0], {
        pedidoId: pedido.id, eventoId: `cierre:${pedido.embarqueId}:${pedido.id}`,
        // #1241: conservar el hecho físico incluso si la proyección financiera está apagada.
        conservarEvento: true,
        entregadoAt: fechaEntregaCierre, lineas: lineasCierre,
        pedido: { total: toNumber(pedido.total), totalPagado: toNumber(pedido.totalPagado), saldo: Math.max(0, toNumber(pedido.total) - toNumber(pedido.totalPagado)) },
      })
    }

    // PARCIAL (PR-1, integridad de entrega parcial): entrega interina que NO
    // toca la obligación económica (`total`/`totalPagado`/`saldo`), NO crea
    // pedido hijo y NO registra pagos (eso es PR-2). Solo acumula lo entregado
    // físicamente y deja el pendiente re-planificable.
    if (cuadre.entregado === 'PARCIAL') {
      return this.procesarEntregaParcial(client, pedido, entProd, cuadre, userRole, userId, pedidosActualizados, metodosRequieren, cobroCierre, fechaEntregaCierre)
    }

    // #1057 (F3 de #1060): el precio del cierre es de solo lectura para todos. Se usa SIEMPRE el
    // precio congelado del pedido; `cuadre.preciosReales` se ignora (el cierre avisa si difería).
    // Corregir un precio se hace desde el pedido, con el permiso por usuario (ADR-CIERRE-004).
    const precios: PreciosPedido = preciosOriginales

    // Valor entregado EN ESTE cierre (comisión / totalVentas / auditoría de
    // precio). NO es la obligación económica del pedido — ver más abajo.
    const totalReal = valorEntregaCierre(precios, pedido, entProd)

    // PR-1: la obligación económica del pedido NO se recalcula desde lo
    // entregado. `total` se conserva; `saldo = total - totalPagado`.
    const totalObligacion = toNumber(pedido.total)

    // PR-2 (ADR-PAGO-EMBARQUE-CAPTURA-001): `cuadre.pagos` = SOLO dinero NUEVO de
    // esta misión (el asistente ya no prellena con los pagos previos). El
    // `totalPagado` del pedido se INCREMENTA por ese monto — nunca se pisa ni se
    // recorta. El guard `entregaPrevia` de PR-1 (defensa contra el prellenado)
    // desaparece.
    const totalPagadoPrevio = toNumber(pedido.totalPagado)

    // Acumular lo entregado sobre lo ya entregado (pedido re-planificado que
    // completa su faltante). En un pedido fresco `pedido.cXEnt` es 0.
    const entAcum: ProductosEntregados = {
      cPacaAguaEnt: (pedido.cPacaAguaEnt || 0) + (entProd.cPacaAguaEnt || 0),
      cPacaHieloEnt: (pedido.cPacaHieloEnt || 0) + (entProd.cPacaHieloEnt || 0),
      cBotellonFabEnt: (pedido.cBotellonFabEnt || 0) + (entProd.cBotellonFabEnt || 0),
      cBotellonDomEnt: (pedido.cBotellonDomEnt || 0) + (entProd.cBotellonDomEnt || 0),
      cBolsaAguaEnt: (pedido.cBolsaAguaEnt || 0) + (entProd.cBolsaAguaEnt || 0),
      cBolsaHieloEnt: (pedido.cBolsaHieloEnt || 0) + (entProd.cBolsaHieloEnt || 0),
    }

    // Guard F7 (ADR-PAGO-EMBARQUE-CAPTURA-001 §5): el cobro NUEVO de esta misión
    // no puede exceder el saldo pendiente ANTES de aplicarlo. Lo ya pagado en
    // misiones/prepagos previos NO cuenta contra este tope — sólo el delta de
    // este cierre. Sin tolerancia porcentual: `total` ya NO se recalcula (PR-1),
    // así que no hay drift de redondeo que absorber, y la CHECK de Postgres
    // `chk_pedido_montopagado_le_total` es exacta — un guard más laxo dejaría
    // pasar montos que luego abortan toda la tx del cierre por constraint.
    const saldoPendientePrevio = totalObligacion - totalPagadoPrevio
    // #1224: con otras deudas el cobro se reparte (fiado más antiguo primero); al pedido llega solo su parte, que
    // nunca pasa de su saldo. Sin otras deudas el cobro es del pedido y el guard de siempre aplica.
    const pagosDelPedido = await this.repartirCobroCierre(client, pedido, cuadre.pagos, saldoPendientePrevio, cobroCierre, userId)
    const montoPedido = pagosDelPedido.reduce((sum, p) => sum + p.monto, 0)
    if (montoPedido > saldoPendientePrevio + 0.01) {
      throw new Error(`PAGOS_EXCEDIDOS: el cobro de misión ($${montoPedido}) excede el saldo pendiente ($${saldoPendientePrevio}) del pedido #${pedido.numero}`)
    }
    // Clamp defensivo al centavo: garantiza `totalPagado <= total` aunque el
    // epsilon del guard deje pasar una fracción.
    const nuevoTotalPagado = Math.min(totalObligacion, totalPagadoPrevio + montoPedido)

    const estadoPago = calcularEstadoPago(totalObligacion, nuevoTotalPagado)

    // Update pedido
    const tx = client as unknown as {
      pedido: {
        update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>
        create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; numero: number }>
      }
      pago: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
      factura: { update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown> }
      pedidoItem: { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<unknown> }
      historial: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
      embarque: { findUnique: (args: { where: { id: string }; select?: Record<string, boolean> }) => Promise<{ id: string; estado: string; numero: number } | null> }
    }
    await tx.pedido.update({
      where: { id: pedido.id },
      data: {
        estadoEntrega: 'ENTREGADO',
        estado: 'ENTREGADO',
        ...(fechaEntregaCierre ? { entregadoAt: fechaEntregaCierre } : {}),
        estadoPago,
        cPacaAguaEnt: entAcum.cPacaAguaEnt,
        cPacaHieloEnt: entAcum.cPacaHieloEnt,
        cBotellonFabEnt: entAcum.cBotellonFabEnt,
        cBotellonDomEnt: entAcum.cBotellonDomEnt,
        cBolsaAguaEnt: entAcum.cBolsaAguaEnt,
        cBolsaHieloEnt: entAcum.cBolsaHieloEnt,
        precioPacaAgua: precios.pacaAgua,
        precioPacaHielo: precios.pacaHielo,
        precioBotellonFab: precios.botellonFab,
        precioBotellonDom: precios.botellonDom,
        precioBolsaAgua: precios.bolsaAgua,
        precioBolsaHielo: precios.bolsaHielo,
        total: totalObligacion,
        totalPagado: nuevoTotalPagado,
        saldo: totalObligacion - nuevoTotalPagado,
      },
    })

    // Update PedidoItems (cantidad acumulada)
    await this.updatePedidoItems(client, pedido, entAcum, precios)

    // B-11: audita SOLO un cambio de precio unitario con autoridad (ADMIN),
    // con antes/después. El valor entregado en el cierre se registra aparte.
    await this.logPrecioCierre(client, pedido, preciosOriginales, precios, totalReal, userId)

    pedidosActualizados.push({ id: pedido.id, estado: 'ENTREGADO' })

    // Register payments (PR-2, ADR-PAGO-EMBARQUE-CAPTURA-001 §7): `cuadre.pagos`
    // es SIEMPRE dinero nuevo de esta misión (se retiró el prellenado histórico
    // del cierre y el guard `entregaPrevia` de PR-1). Se registran siempre, con
    // `embarqueId` = el embarque que se cierra.
    // ADR-PAGO-REPORTADO-CONFIRMADO-001: digital cobrado en ruta nace REPORTADO
    // (§2: métodos configurables). El use case pasa la lista resuelta; si no,
    // se lee acá (fallback para llamadas directas al service).
    const metodosConfirmacion =
      metodosRequieren ??
      (await leerMetodosRequierenConfirmacion(
        client as unknown as Parameters<typeof leerMetodosRequierenConfirmacion>[0],
      ))
    for (const pago of pagosDelPedido) {
      if (pago.monto > 0) {
        await tx.pago.create({
          data: {
            pedidoId: pedido.id,
            metodo: pago.metodo as MetodoPago,
            monto: pago.monto,
            // #1224: el dinero del cierre lo recibió el repartidor del embarque.
            ...(cobroCierre ? { recibidoPorId: cobroCierre.recibidoPorId } : {}),
            // ADR-PAGO-EMBARQUE-CAPTURA-001: cobro registrado en el cierre →
            // capturado EN ese embarque. `pedido.embarqueId` acá ES el embarque
            // que se cierra (fetchPedidosForEmbarque filtra por él), no un proxy
            // de asignación — la invariante "no derivar de Pedido.embarqueId"
            // aplica al flujo del repartidor, no a este.
            embarqueId: pedido.embarqueId,
            ...datosConfirmacionInicial(pago.metodo, metodosConfirmacion),
          },
        })
      }
    }

    // Update factura
    // FIX: Factura.fecha se fijaba una sola vez con @default(now()) al
    // crear el Pedido (CrearPedidoUseCase paso 9), y nunca se volvía a
    // tocar. Si el pedido nace un día y termina de entregarse otro (quedó
    // NO_ENTREGADO/atrapado en un embarque y se resuelve después), la
    // factura actualizaba montos/estado con los datos reales del cierre
    // pero mostraba la fecha de creación del pedido, no la de la entrega
    // real. Se sincroniza acá, en el único punto donde el pedido pasa a
    // ENTREGADO de forma definitiva.
    if (pedido.factura) {
      await tx.factura.update({
        where: { id: pedido.factura.id },
        data: {
          ...(fechaEntregaCierre ? { fecha: fechaEntregaCierre } : {}),
          total: totalObligacion,
          saldo: totalObligacion - nuevoTotalPagado,
          montoPagado: nuevoTotalPagado,
          estado: nuevoTotalPagado >= totalObligacion ? 'PAGADA' : (nuevoTotalPagado > 0 ? 'PARCIAL' : 'EMITIDA'),
        },
      })
    }

    // PR-1: el faltante ya NO genera pedido hijo — el pendiente vive en el
    // propio pedido. La rama PARCIAL se procesa en `procesarEntregaParcial`.

    return totalReal
  }

  /**
   * PARCIAL (PR-1 + PR-2): cierre con entrega incompleta. Interino, sin N2.
   *  - acumula lo entregado físicamente sobre lo ya entregado;
   *  - NO recalcula `total` (obligación económica intacta — PR-1);
   *  - SÍ registra `cuadre.pagos` (dinero nuevo de esta misión) con
   *    `embarqueId` = el embarque que se cierra, e INCREMENTA `totalPagado`
   *    (ADR-PAGO-EMBARQUE-CAPTURA-001 §7 / F9 — simétrico con la rama COMPLETO);
   *  - NO crea pedido hijo;
   *  - deja el pedido `PENDIENTE` + `embarqueId = null` (re-planificable);
   *  - si la acumulación completa lo pedido, lo marca `ENTREGADO`.
   *
   * @returns el valor entregado EN ESTE cierre (para comisión / totalVentas).
   */
  private async procesarEntregaParcial(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    entProd: ProductosEntregados,
    cuadre: CerrarEmbarqueInput['pedidos'][number],
    _userRole: string | undefined,
    userId: string | undefined,
    pedidosActualizados: Array<{ id: string; estado: string }>,
    metodosRequieren?: string[],
    cobroCierre?: CobroCierreContexto,
    fechaEntregaCierre: Date | null = null,
  ): Promise<number> {
    const tx = client as unknown as {
      pedido: { update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown> }
      pedidoItem: { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<unknown> }
      pago: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
      factura: { update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown> }
      historial: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
    }

    const acum: ProductosEntregados = {
      cPacaAguaEnt: (pedido.cPacaAguaEnt || 0) + (entProd.cPacaAguaEnt || 0),
      cPacaHieloEnt: (pedido.cPacaHieloEnt || 0) + (entProd.cPacaHieloEnt || 0),
      cBotellonFabEnt: (pedido.cBotellonFabEnt || 0) + (entProd.cBotellonFabEnt || 0),
      cBotellonDomEnt: (pedido.cBotellonDomEnt || 0) + (entProd.cBotellonDomEnt || 0),
      cBolsaAguaEnt: (pedido.cBolsaAguaEnt || 0) + (entProd.cBolsaAguaEnt || 0),
      cBolsaHieloEnt: (pedido.cBolsaHieloEnt || 0) + (entProd.cBolsaHieloEnt || 0),
    }

    if (
      acum.cPacaAguaEnt > (pedido.cPacaAguaPed || 0) ||
      acum.cPacaHieloEnt > (pedido.cPacaHieloPed || 0) ||
      acum.cBotellonFabEnt > (pedido.cBotellonFabPed || 0) ||
      acum.cBotellonDomEnt > (pedido.cBotellonDomPed || 0) ||
      acum.cBolsaAguaEnt > (pedido.cBolsaAguaPed || 0) ||
      acum.cBolsaHieloEnt > (pedido.cBolsaHieloPed || 0)
    ) {
      throw new Error(`ENTREGA_EXCEDE_PEDIDO: la entrega acumulada supera lo pedido en #${pedido.numero}`)
    }

    const totalPedido =
      (pedido.cPacaAguaPed || 0) + (pedido.cPacaHieloPed || 0) +
      (pedido.cBotellonFabPed || 0) + (pedido.cBotellonDomPed || 0) +
      (pedido.cBolsaAguaPed || 0) + (pedido.cBolsaHieloPed || 0)
    const totalEntregadoAcum =
      acum.cPacaAguaEnt + acum.cPacaHieloEnt + acum.cBotellonFabEnt +
      acum.cBotellonDomEnt + acum.cBolsaAguaEnt + acum.cBolsaHieloEnt
    const completo = totalEntregadoAcum >= totalPedido && totalPedido > 0 &&
      pedido.items.every(i => (i.cantRegaloEntrega ?? 0) === (i.cantRegaloPedido ?? 0))

    // PR-2 (ADR-PAGO-EMBARQUE-CAPTURA-001 §7 / F9): cobro nuevo de esta misión.
    const totalObligacionPed = toNumber(pedido.total)
    const totalPagadoPrevio = toNumber(pedido.totalPagado)
    const saldoPendientePrevio = totalObligacionPed - totalPagadoPrevio
    // #1224: mismo reparto que la rama COMPLETO.
    const pagosDelPedido = await this.repartirCobroCierre(client, pedido, cuadre.pagos, saldoPendientePrevio, cobroCierre, userId)
    const montoPagado = pagosDelPedido.reduce((sum, p) => sum + p.monto, 0)
    // Mismo guard F7 exacto que la rama COMPLETO (ver comentario allá).
    if (montoPagado > saldoPendientePrevio + 0.01) {
      throw new Error(`PAGOS_EXCEDIDOS: el cobro de misión ($${montoPagado}) excede el saldo pendiente ($${saldoPendientePrevio}) del pedido #${pedido.numero}`)
    }
    const nuevoTotalPagado = Math.min(totalObligacionPed, totalPagadoPrevio + montoPagado)
    // Los campos de dinero (totalPagado/saldo) SOLO se escriben si hubo cobro
    // nuevo en esta misión (F9). Sin cobro, la obligación económica queda
    // intacta byte a byte (PR-1).
    const camposDinero = montoPagado > 0
      ? {
          totalPagado: nuevoTotalPagado,
          saldo: totalObligacionPed - nuevoTotalPagado,
        }
      : {}
    // G5.5 (bug encontrado al preparar `chk_pedido_estadopago_proyectado`):
    // `estadoPago` SIEMPRE se recalcula, no solo cuando hay cobro nuevo —
    // `estadoEntrega` puede pasar de PENDIENTE a ENTREGADO en este mismo
    // update (variable `completo`, unas líneas abajo) sin que haya habido
    // ningún pago en ESTA misión (p.ej. un pedido ya prepago-completo que
    // termina de entregarse). Si `estadoPago` solo se tocara dentro de
    // `camposDinero`, esa fila quedaba mintiendo (ANTICIPADO con
    // estadoEntrega=ENTREGADO, en vez de PAGADO) — exactamente lo que
    // `chk_pedido_estadopago_proyectado` fue diseñado para atrapar.
    const estadoPago = calcularEstadoPago(totalObligacionPed, nuevoTotalPagado, completo ? 'ENTREGADO' : 'PENDIENTE')

    // #1057: el precio del cierre es de solo lectura; se usa el precio congelado del pedido.
    const precios: Record<string, number | undefined> = {}

    await tx.pedido.update({
      where: { id: pedido.id },
      data: {
        cPacaAguaEnt: acum.cPacaAguaEnt,
        cPacaHieloEnt: acum.cPacaHieloEnt,
        cBotellonFabEnt: acum.cBotellonFabEnt,
        cBotellonDomEnt: acum.cBotellonDomEnt,
        cBolsaAguaEnt: acum.cBolsaAguaEnt,
        cBolsaHieloEnt: acum.cBolsaHieloEnt,
        estadoEntrega: completo ? 'ENTREGADO' : 'PENDIENTE',
        estado: completo ? 'ENTREGADO' : 'PENDIENTE',
        ...(fechaEntregaCierre && (completo || !pedido.entregadoAt) ? { entregadoAt: fechaEntregaCierre } : {}),
        embarqueId: completo ? pedido.embarqueId : null,
        estadoPago,
        ...camposDinero,
        ...precios,
        // total: NO SE RECALCULA (obligación económica intacta — PR-1).
        // totalPagado: se INCREMENTA por el cobro de misión (PR-2 / F9), nunca se pisa.
      },
    })

    // Registrar el cobro nuevo de esta misión (ADR-PAGO-EMBARQUE-CAPTURA-001 §7).
    if (montoPagado > 0) {
      const metodosConfirmacion =
        metodosRequieren ??
        (await leerMetodosRequierenConfirmacion(
          client as unknown as Parameters<typeof leerMetodosRequierenConfirmacion>[0],
        ))
      for (const pago of pagosDelPedido) {
        if (pago.monto > 0) {
          await tx.pago.create({
            data: {
              pedidoId: pedido.id,
              metodo: pago.metodo as MetodoPago,
              monto: pago.monto,
              embarqueId: pedido.embarqueId,
              ...(cobroCierre ? { recibidoPorId: cobroCierre.recibidoPorId } : {}),
              ...datosConfirmacionInicial(pago.metodo, metodosConfirmacion),
            },
          })
        }
      }
    }

    const itemAcum: Record<string, number> = {
      PACA_AGUA: acum.cPacaAguaEnt,
      PACA_HIELO: acum.cPacaHieloEnt,
      BOTELLON: acum.cBotellonFabEnt + acum.cBotellonDomEnt,
      BOLSA_AGUA: acum.cBolsaAguaEnt,
      BOLSA_HIELO: acum.cBolsaHieloEnt,
    }
    for (const item of pedido.items) {
      const c = itemAcum[item.producto]
      if (c !== undefined) {
        await tx.pedidoItem.updateMany({
          where: { pedidoId: pedido.id, producto: item.producto },
          data: { cantEntrega: c },
        })
      }
    }

    // #660: un cobro parcial también mueve la factura. El dinero siempre
    // sale del pedido canónico; la fecha solo cambia al completar la entrega.
    if ((completo || montoPagado > 0) && pedido.factura) {
      await tx.factura.update({
        where: { id: pedido.factura.id },
        data: {
          ...(completo && fechaEntregaCierre ? { fecha: fechaEntregaCierre } : {}),
          total: totalObligacionPed,
          saldo: totalObligacionPed - nuevoTotalPagado,
          montoPagado: nuevoTotalPagado,
          estado: nuevoTotalPagado >= totalObligacionPed ? 'PAGADA' : (nuevoTotalPagado > 0 ? 'PARCIAL' : 'EMITIDA'),
        },
      })
    }

    await tx.historial.create({
      data: {
        entidad: 'Pedido',
        registroId: pedido.id,
        accion: 'ENTREGA_PARCIAL_CIERRE',
        datos: JSON.stringify({
          pedidoNumero: pedido.numero,
          embarqueId: pedido.embarqueId,
          entregadoAcumulado: totalEntregadoAcum,
          totalPedido,
          completo,
          cobradoMision: montoPagado,
          totalPagado: nuevoTotalPagado,
          usuario: userId || 'unknown',
        }),
        usuarioId: userId,
      },
    })

    // #447: sale de la misión con algo entregado; la siguiente descuenta este acumulado.
    if (!completo && pedido.embarqueId) await registrarAcumuladoAlSalir(client as unknown as Parameters<typeof registrarAcumuladoAlSalir>[0], pedido, pedido.embarqueId, acum, userId)
    pedidosActualizados.push({ id: pedido.id, estado: completo ? 'ENTREGADO' : 'PENDIENTE' })

    // Comisión / totalVentas: solo el valor entregado EN ESTE cierre.
    const originales = preciosCongelados(pedido)
    const valorEntregadoEnCierre = valorEntregaCierre(originales, pedido, entProd)

    // B-11: el precio del cierre es de solo lectura (#1057).
    await this.logPrecioCierre(client, pedido, originales, originales, valorEntregadoEnCierre, userId)

    return valorEntregadoEnCierre
  }

  /** #1224: total y pagado vigentes del pedido (el resto de la foto sigue igual). */
  private async releerDinero(client: TxOrPrisma, pedido: PedidoRawInput): Promise<PedidoRawInput> {
    const db = client as unknown as {
      pedido: {
        findUnique: (args: { where: { id: string }; select: { total: true; totalPagado: true } }) =>
          Promise<{ total: PedidoRawInput['total']; totalPagado: PedidoRawInput['totalPagado'] } | null>
      }
    }
    const fresco = await db.pedido.findUnique({ where: { id: pedido.id }, select: { total: true, totalPagado: true } })
    return fresco ? { ...pedido, total: fresco.total, totalPagado: fresco.totalPagado } : pedido
  }

  /**
   * #1224: reparte el cobro del cierre como la hoja del repartidor: fiados más antiguos, luego este pedido (hasta su
   * saldo), luego los más nuevos; el sobrante queda a favor del cliente. Cada abono y el sobrante quedan con el
   * embarque y el repartidor, así la caja del cierre (`coleccionarPagosDeMision`) los suma.
   *
   * Devuelve lo que se registra en ESTE pedido. Sin contexto, sin cobro, venta sin cliente o sin otras deudas,
   * devuelve los pagos tal cual (camino de siempre).
   */
  private async repartirCobroCierre(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    pagos: PagoCuadre[],
    saldoPendientePrevio: number,
    cobroCierre: CobroCierreContexto | undefined,
    userId: string | undefined,
  ): Promise<PagoCuadre[]> {
    const lineas = pagos.filter((p) => p.monto > 0)
    if (!cobroCierre || !lineas.length || isConsumidorFinalCanonical(pedido.clienteId)) return pagos
    const reparto = await aplicarCobroEntregaFifo(client as unknown as Prisma.TransactionClient, {
      clienteId: pedido.clienteId,
      pedidosBloqueados: cobroCierre.pedidosBloqueados,
      pedidoId: pedido.id,
      pedidoNumero: pedido.numero,
      saldoPedidoCentavos: Math.round(Math.max(0, saldoPendientePrevio) * 100),
      pagos: lineas.map((p) => ({ metodo: p.metodo as LineaCobroFiado['metodo'], monto: p.monto })),
      // Clave estable por embarque y pedido: el cierre ya se deduplica por su propio offlineId.
      offlineId: `cierre:${cobroCierre.embarqueId}:${pedido.id}`,
      extrasPago: { recibidoPorId: cobroCierre.recibidoPorId, ocurridoAt: null, embarqueId: cobroCierre.embarqueId },
      origen: 'CIERRE_EMBARQUE',
      usuarioId: userId,
    })
    return reparto ? reparto.pagosPedido : pagos
  }

  /**
   * Maneja caso NO_ENTREGADO: reasigna a nuevo embarque o desasigna.
   * @returns 0 (no genera venta)
   */
  private async procesarNoEntregado(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    cuadre: CerrarEmbarqueInput['pedidos'][number],
    pedidosActualizados: Array<{ id: string; estado: string }>,
    userId?: string,
  ): Promise<number> {
    const tx = client as unknown as {
      pedido: { update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown> }
      embarque: { findUnique: (args: { where: { id: string }; select?: Record<string, boolean> }) => Promise<{ id: string; estado: string; numero: number } | null> }
      pedidoItem: { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<unknown> }
    }

    // B-08 (Adenda v1.2 §4): `NO_ENTREGADO` significa "0 unidades NUEVAS en esta
    // misión", no anulación ni devolución de lo ya entregado. Antes se ponían a 0
    // `Pedido.cXEnt` y `PedidoItem.cantEntrega`, borrando el cumplimiento histórico
    // de misiones anteriores. Ahora se CONSERVA el acumulado y el estado resultante
    // se deriva del cumplimiento comercial acumulado:
    //   0 entregado            → NO_ENTREGADO (como antes)
    //   0 < acumulado < pedido → PENDIENTE, replanificable
    //   acumulado = pedido     → ya ENTREGADO: no se degrada ni se toca
    const ceros: ProductosEntregados = {
      cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0,
      cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
    }
    const filas = acumuladoPorProducto(pedido, ceros)

    // Revisión de PR-1A: la completitud se evalúa POR PRODUCTO, nunca por la suma
    // total. Con sumas iguales pero líneas inconsistentes (p. ej. 15 PACA_AGUA
    // entregadas sobre 10 pedidas y 0 de 5 BOLSA_AGUA) el pedido NO está completo.
    // Si algún producto excede lo pedido, el dato viola 0 ≤ cantEntrega ≤ cantPedido
    // (invariante I-01): se rechaza explícitamente en vez de decidir un estado.
    const excedido = filas.find((f) => f.acum > f.pedido)
    if (excedido) {
      throw new Error(
        `ENTREGA_INCONSISTENTE: el pedido #${pedido.numero} tiene más entregado que pedido en ${excedido.producto} (${excedido.acum}/${excedido.pedido}); revise las cantidades antes de cerrar`,
      )
    }
    const conLineas = filas.filter((f) => f.pedido > 0)
    const totalEntregado = filas.reduce((s, f) => s + f.acum, 0)
    const completoPorProducto = conLineas.length > 0 && conLineas.every((f) => f.acum === f.pedido) &&
      pedido.items.every(i => (i.cantRegaloEntrega ?? 0) === (i.cantRegaloPedido ?? 0))

    if (completoPorProducto) {
      pedidosActualizados.push({ id: pedido.id, estado: pedido.estadoEntrega })
      return 0
    }

    const parcialmenteEntregado = totalEntregado > 0 || pedido.items.some(i => (i.cantRegaloEntrega ?? 0) > 0)
    const updateData: Record<string, unknown> = parcialmenteEntregado
      ? {
          estadoEntrega: 'PENDIENTE',
          estado: 'PENDIENTE',
          embarqueId: null,
          // chk_pedido_estadopago_proyectado: el estado de pago depende del de entrega.
          estadoPago: calcularEstadoPago(toNumber(pedido.total), toNumber(pedido.totalPagado), 'PENDIENTE'),
        }
      : {
          estadoEntrega: 'NO_ENTREGADO',
          estado: 'NO_ENTREGADO',
          embarqueId: null,
        }

    if (cuadre.nuevoEmbarqueId) {
      const nuevoEmbarque = await tx.embarque.findUnique({
        where: { id: cuadre.nuevoEmbarqueId },
        select: { id: true, estado: true, numero: true },
      })
      if (!nuevoEmbarque) {
        throw new Error(`EMBARQUE_DESTINO_NOT_FOUND: Embarque destino ${cuadre.nuevoEmbarqueId} no existe`)
      }
      if (nuevoEmbarque.estado !== EstadoEmbarque.ABIERTO && nuevoEmbarque.estado !== EstadoEmbarque.EN_RUTA) {
        throw new Error(`EMBARQUE_DESTINO_NO_DISPONIBLE: Embarque destino #${nuevoEmbarque.numero} esta ${nuevoEmbarque.estado}`)
      }
      updateData.estadoEntrega = 'EN_RUTA'
      updateData.estado = 'EN_RUTA'
      updateData.embarqueId = cuadre.nuevoEmbarqueId
    }

    await tx.pedido.update({ where: { id: pedido.id }, data: updateData })
    // #447: lo ya entregado sigue en el pedido; la próxima misión no lo cuenta como suyo.
    if (parcialmenteEntregado && pedido.embarqueId) {
      await registrarAcumuladoAlSalir(client as unknown as Parameters<typeof registrarAcumuladoAlSalir>[0], pedido, pedido.embarqueId, pedido, userId)
    }

    pedidosActualizados.push({ id: pedido.id, estado: updateData.estadoEntrega as string })
    return 0
  }

  private async updatePedidoItems(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    entProd: ProductosEntregados,
    precios: PreciosPedido,
  ): Promise<void> {
    const tx = client as unknown as {
      pedidoItem: { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<unknown> }
    }

    // B-13: el pedido tiene UN ítem `BOTELLON` (las columnas legacy Fab/Dom se
    // reparten por canal, ver `Pedido.toLegacyFields`). Antes se buscaban ítems
    // `BOTELLON_FAB`/`BOTELLON_DOM`, que no existen: `updateMany` no afectaba
    // ninguna fila y `PedidoItem.cantEntrega` de botellones quedaba en 0 aunque
    // el pedido estuviera ENTREGADO. El precio es el de la columna del canal.
    const precioBotellon = (pedido.cBotellonFabPed || 0) > 0 ? precios.botellonFab : precios.botellonDom || precios.botellonFab

    const itemUpdates = [
      { producto: 'PACA_AGUA', cantidad: entProd.cPacaAguaEnt, precio: precios.pacaAgua },
      { producto: 'PACA_HIELO', cantidad: entProd.cPacaHieloEnt, precio: precios.pacaHielo },
      { producto: 'BOTELLON', cantidad: entProd.cBotellonFabEnt + entProd.cBotellonDomEnt, precio: precioBotellon },
      { producto: 'BOLSA_AGUA', cantidad: entProd.cBolsaAguaEnt, precio: precios.bolsaAgua },
      { producto: 'BOLSA_HIELO', cantidad: entProd.cBolsaHieloEnt, precio: precios.bolsaHielo },
    ]

    for (const itemUpd of itemUpdates) {
      await tx.pedidoItem.updateMany({
        where: { pedidoId: pedido.id, producto: itemUpd.producto },
        data: {
          cantEntrega: itemUpd.cantidad,
          precio: itemUpd.precio || 0,
        },
      })
    }
  }

  /**
   * B-11 (Adenda v1.2 §4): `Historial.PRECIO_CIERRE` registra únicamente un
   * cambio de PRECIO UNITARIO (antes/después por producto). Antes comparaba el
   * valor de lo entregado en ESTE cierre (`totalReal`) con `Pedido.total`
   * completo: magnitudes inconmensurables que fabricaban "cambios de precio"
   * al completar el remanente de un pedido parcial, sin tocar ningún precio.
   * `valorEntregadoEnCierre` va como dato informativo, nunca como precio del pedido.
   */
  private async logPrecioCierre(
    client: TxOrPrisma,
    pedido: PedidoRawInput,
    originales: PreciosPedido,
    aplicados: PreciosPedido,
    valorEntregadoEnCierre: number,
    userId: string | undefined,
  ): Promise<void> {
    const tx = client as unknown as {
      historial: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> }
    }

    const etiquetas: Record<keyof PreciosPedido, string> = {
      pacaAgua: 'PACA_AGUA',
      pacaHielo: 'PACA_HIELO',
      botellonFab: 'BOTELLON_FAB',
      botellonDom: 'BOTELLON_DOM',
      bolsaAgua: 'BOLSA_AGUA',
      bolsaHielo: 'BOLSA_HIELO',
    }
    const cambios = (Object.keys(etiquetas) as Array<keyof PreciosPedido>)
      .filter((k) => Math.abs(aplicados[k] - originales[k]) > 0.001)
      .map((k) => ({ producto: etiquetas[k], antes: originales[k], despues: aplicados[k] }))

    if (cambios.length === 0) return

    await tx.historial.create({
      data: {
        entidad: 'Pedido',
        registroId: pedido.id,
        accion: 'PRECIO_CIERRE',
        datos: JSON.stringify({
          pedidoNumero: pedido.numero,
          cambios,
          valorEntregadoEnCierre,
          usuario: userId || 'unknown',
        }),
        usuarioId: userId,
      },
    })
  }

  // PR-1: `crearPedidoHijo` (copia productiva del cierre) se elimina — la rama
  // PARCIAL ya no materializa el faltante como un pedido nuevo. La versión
  // canónica sigue disponible en el agregado de dominio
  // (`Pedido.crearPedidoHijo()`) para el inventario/migración legacy (ADR PR-1 §8).
}
