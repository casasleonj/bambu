import { cambiosMonetariosGastos, huellaEfectivoCierre } from './cierre-huella-efectivo'
import { leerBaseDelDia } from './base-caja-dia'
import { calcularInventarioCierre } from './inventario-cierre'
import { ajustesInventarioEntre } from './ajustes-inventario'
import { proyectarGasto, ultimasCorreccionesGastos } from './gastos-correcciones'
import { Prisma, EstadoEntrega, EstadoFactura, MetodoPago } from '@prisma/client'
import { sueldosPendientesAl } from '@/lib/sueldos-pendientes'
import { saldosRedondeoCentavos } from '@/lib/redondeo-pago'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { whereEmbarquesPendientesCierreDia } from '@/lib/cierre-dia-embarques'
import { comisionesDelCierre } from '@/lib/comision-pagada'
import { resumirAbonosDelDia } from '@/lib/cobro-cartera'
import { leerAbonosDeudaDelDia } from '@/lib/abono-deuda-caja'
import { entregadoPorOrigen, resumirEntregadoCierre, resumirVentasCierre } from '@/lib/cierre-totales'
import { logger } from '@/lib/logger'
import { detalleUnidadesEntregadasDelDia, origenSalidaArqueo, unidadesFisicasEntregadas } from '@/lib/unidades-entregadas-dia'
import { leerVentasEntregadasDiaPorPedido } from '@/modules/dashboard/infrastructure/ventas-entregadas.repository'
import { leerEntregasConsulta } from '@/lib/entregas-consulta'
import { resolverStockInicial, resolverStockInicialDetallado } from '@/lib/stock-inicial'
import { leerInventarioUbicaciones } from '@/lib/cierre-inventario-ubicaciones'
import { PRODUCTOS_INVENTARIO, type ProductoInventario } from '@/lib/salidas-fabrica'
import { PAGO_DE_PEDIDO_VIGENTE } from '@/lib/pago-confirmacion'
import { desglosarCobros, detallarPorConfirmar, listarGastosDelDia } from '@/lib/cierre-desglose-cobros'
import { leerFiadosDeEntregasDelDia } from '@/lib/cierre-fiados-por-entrega'
import { resumirGastosPorMedio } from '@/lib/gastos-medios'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { clasificarCobrosDePedidos } from '@/lib/cobro-clasificacion-db'
import { importesEntregaPedido } from '@/lib/valor-entregado-pedido'
import { separarPorConfirmacion } from '@/lib/cierre-cobro-confirmado'
import { getPedidoClienteDisplay } from '@/lib/pedido-display'

type PagoMetodoMonto = { metodo: MetodoPago; monto: unknown }

/** #631: máximo de filas del detalle de pagos por confirmar de días anteriores (el total no se recorta). */
const LIMITE_DETALLE_POR_CONFIRMAR = 50
const SELECT_POR_CONFIRMAR = {
  id: true, metodo: true, monto: true, createdAt: true,
  pedido: { select: { id: true, numero: true, negocioId: true, negocio: { select: { nombre: true } }, cliente: { select: { id: true, nombre: true, apellido: true } }, factura: { select: { numero: true } } } },
} satisfies Prisma.PagoSelect
type DiasPreviosAgg = { _count: number; _sum: { monto: unknown } }

/**
 * ADR-PAGO-REPORTADO-CONFIRMADO-001 §6 — desglose informativo de pagos sin
 * confirmar para el reporte de cierre. Una sola pasada sobre los pagos.
 */
export function buildPorConfirmar(pagosHoy: PagoMetodoMonto[], diasPrevios: DiasPreviosAgg) {
  const porMetodo: Record<string, number> = {
    EFECTIVO: 0, TRANSFERENCIA: 0, NEQUI: 0, DAVIPLATA: 0, BONO: 0,
  }
  let total = 0
  for (const p of pagosHoy) {
    const m = Number(p.monto)
    total += m
    if (p.metodo in porMetodo) porMetodo[p.metodo] += m
  }
  return {
    total,
    count: pagosHoy.length,
    porMetodo,
    diasPreviosCount: diasPrevios._count,
    diasPreviosTotal: Number(diasPrevios._sum.monto ?? 0),
  }
}


/** #511/#513: único resumen financiero, siempre leído del servidor. */
export async function construirResumenCierre(prisma: Prisma.TransactionClient, fechaStr: string, incluirUbicaciones=false) {
  const startOfDay = startOfDayInBogota(fechaStr)
  const endOfDay = new Date(startOfDay.getTime() + 86_400_000)
  const dateRange = { gte: startOfDay, lt: endOfDay }
    const [
      embarquesAbiertos,
      pedidos,
      produccion,
      notasCredito,
      facturas,
      embarquesDetalle,
      pedidosCancelados,
      pedidosNoEntregados,
      pedidosAnulados,
      clientesNuevos,
      descuentos,
      pagosReportadosHoyRaw,
      reportadosDiasPreviosAgg,
      pagosCapturadosHoy,
      reportadosDiasPreviosRaw,
      gastosLista,
    ] = await Promise.all([
      prisma.embarque.findMany({
        where: whereEmbarquesPendientesCierreDia(dateRange),
        select: { id: true, numero: true, trabajador: { select: { nombre: true } } },
      }),
      prisma.pedido.findMany({
        where: {
          fecha: dateRange,
          estadoEntrega: { notIn: [EstadoEntrega.CANCELADO, EstadoEntrega.ANULADO] },
        },
        // #631: el nombre del cliente es para la lista «A quién se fió hoy».
        include: { cliente: { select: { nombre: true, apellido: true } }, negocio: { select: { nombre: true } }, items: true },
        // F-B: los métodos de pago ya no salen de aquí (ver `pagosCapturadosHoy`).
      }),
      // #645: puede haber varias producciones el mismo día (otro sellador u otro turno); el cierre las suma.
      prisma.produccion.findMany({
        where: { fecha: dateRange },
        include: { items: true, trabajador: { select: { nombre: true } } },
        // #1207: mismo orden que el cierre usa para leer la última producción (desempate por id).
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      // #885: `entregadoAt` y la reducción comercial deciden si la nota corrige una entrega de un día anterior.
      prisma.notaCredito.findMany({ where: { fecha: dateRange }, include: { pedido: { select: { fecha: true, entregadoAt: true } }, reduccionComercial: { select: { id: true } } } }),
      prisma.factura.findMany({
        where: { fecha: dateRange },
        include: { cliente: { select: { nombre: true } } },
      }),
      prisma.embarque.findMany({
        where: { fecha: dateRange },
        include: {
          trabajador: { select: { nombre: true } },
          ruta: { select: { nombre: true } },
        },
      }),
      prisma.pedido.findMany({
        where: { fecha: dateRange, estadoEntrega: EstadoEntrega.CANCELADO },
      }),
      prisma.pedido.findMany({
        where: { fecha: dateRange, estadoEntrega: EstadoEntrega.NO_ENTREGADO },
      }),
      prisma.pedido.findMany({
        where: { fecha: dateRange, estadoEntrega: EstadoEntrega.ANULADO },
      }),
      prisma.cliente.count({ where: { createdAt: dateRange } }),
      prisma.descuentoRepartidor.findMany({
        where: { fecha: dateRange },
        include: { trabajador: { select: { nombre: true } } },
      }),
      // ADR-PAGO-REPORTADO-CONFIRMADO-001 §6: pagos REPORTADO cobrados HOY (por
      // `pago.createdAt`, no por `pedido.fecha` — un pago de fiado de hoy sobre
      // un pedido viejo también cuenta).
      prisma.pago.findMany({
        where: { confirmacion: 'REPORTADO', createdAt: dateRange, regularizacionId: null, ...PAGO_DE_PEDIDO_VIGENTE },
        select: SELECT_POR_CONFIRMAR,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      // ...y los REPORTADO de días anteriores (advertencia, no bloquea).
      prisma.pago.aggregate({
        where: { confirmacion: 'REPORTADO', createdAt: { lt: startOfDay }, ...PAGO_DE_PEDIDO_VIGENTE },
        _sum: { monto: true },
        _count: true,
      }),
      // F-B (auditoría #181): la CAJA del día se concilia por FECHA DE CAPTURA
      // del pago (`Pago.createdAt`), no por `pedido.fecha`. Un efectivo cobrado
      // hoy en un cierre de embarque sobre un pedido de días anteriores entró
      // físicamente a la caja de hoy. Ventas/producto/facturas siguen por
      // `pedido.fecha` (más abajo). Se excluyen los pagos de pedidos
      // ANULADO/CANCELADO (efecto neto $0 — misma regla que el cierre de
      // embarque).
      prisma.pago.findMany({
        where: {
          createdAt: dateRange,
          // #402: un pago de regularización describe un cobro de otro día; no
          // entró a la caja del día en que se registró.
          regularizacionId: null,
          pedido: { estadoEntrega: { notIn: [EstadoEntrega.CANCELADO, EstadoEntrega.ANULADO] } },
        },
        // #631: la fecha del pedido separa «ventas de hoy» de «fiados de días anteriores cobrados hoy».
        // #1145: `recibidoPorId` (TEMPORAL-SIN-EMBARQUE #472) dice quién recibió el dinero
        // físicamente. `null` = la oficina; con trabajador = se cobró en la calle y puede no
        // haber llegado al cajón todavía. El modelo SÍ distingue oficina de reparto; antes
        // el cierre no lo consultaba y sumaba todo como si ya estuviera en la caja.
        select: { id: true, pedidoId: true, metodo: true, monto: true, confirmacion: true, recibidoPorId: true, createdAt: true, pedido: { select: { fecha: true, numero: true, clienteId: true, negocioId: true, negocio: { select: { nombre: true } }, cliente: { select: { nombre: true, apellido: true } } } } },
        // #885: orden estable; el pago por adelantado se toma de los últimos pagos del pedido.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      // #631: detalle de los REPORTADO de días anteriores (los más recientes; el total sigue siendo el agregado).
      prisma.pago.findMany({
        where: { confirmacion: 'REPORTADO', createdAt: { lt: startOfDay }, ...PAGO_DE_PEDIDO_VIGENTE },
        select: SELECT_POR_CONFIRMAR,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: LIMITE_DETALLE_POR_CONFIRMAR,
      }),
      // #646: cada gasto del día (descripción, categoría, hora, quién lo registró e importe) para el desplegable del cierre.
      prisma.gasto.findMany({
        where: { fecha: dateRange },
        select: { id: true, categoria: true, descripcion: true, monto: true, metodoPago: true, fueraDeCaja: true, version: true, fecha: true, responsable: true, embarqueId: true, trabajadorId: true, esPagoPersonal: true, nominaId: true, createdBy: { select: { nombre: true, username: true } } },
        orderBy: [{ fecha: 'asc' }, { id: 'asc' }],
      }),
    ])

    // #499: comisiones del día calculadas por el servidor (repartidores con lo pagado/pendiente + sellador).
    const comisionesAuto = await comisionesDelCierre(prisma, fechaStr, startOfDay, endOfDay)

    // Valor comercial y lo ya entregado de los pedidos CREADOS hoy (informativo: «Pedidos de hoy que aún no salen»).
    const ventas = resumirVentasCierre(pedidos, notasCredito, startOfDay)
    const cobrado = pedidos.reduce((acc, p) => acc + Number(p.totalPagado), 0)
    const exigibles = await leerExigibles(prisma, { id: { in: pedidos.map(p => p.id) } })
    const fiadosDelDia = await leerFiadosDeEntregasDelDia(prisma, dateRange)
    const fiado = fiadosDelDia.reduce((acc, p) => acc + Math.round(p.saldo * 100), 0) / 100

    // F-B: métodos de pago = CAJA, por fecha de captura (`pagosCapturadosHoy`),
    // no por `pedido.pagos` (que sería por `pedido.fecha`).
    const cajaPorMetodo: Record<string, number> = {
      [MetodoPago.EFECTIVO]: 0,
      [MetodoPago.TRANSFERENCIA]: 0,
      [MetodoPago.NEQUI]: 0,
      [MetodoPago.DAVIPLATA]: 0,
      [MetodoPago.BONO]: 0,
    }
    for (const pg of pagosCapturadosHoy) {
      if (pg.metodo in cajaPorMetodo) cajaPorMetodo[pg.metodo] += Number(pg.monto)
    }
    const efectivo = cajaPorMetodo[MetodoPago.EFECTIVO]
    // #1145: parte de ese efectivo que se cobró en la calle (el repartidor lo recibió)
    // y por tanto puede no estar todavía en el cajón. NO se resta de la caja: restarlo
    // afirmaría que no llegó, y tampoco lo sabemos. Lo que se hace es declararlo, para
    // que el número de «debe haber» no se presente como exacto cuando no lo es.
    let efectivoEnReparto = 0
    for (const pg of pagosCapturadosHoy) {
      if (pg.metodo === MetodoPago.EFECTIVO && pg.recibidoPorId) {
        efectivoEnReparto += Math.round(Number(pg.monto) * 100)
      }
    }
    efectivoEnReparto /= 100
    const transferencia = cajaPorMetodo[MetodoPago.TRANSFERENCIA]
    const nequi = cajaPorMetodo[MetodoPago.NEQUI]
    const daviplata = cajaPorMetodo[MetodoPago.DAVIPLATA]
    const bono = cajaPorMetodo[MetodoPago.BONO]

    // #650 (2b): unidades vendidas = entregadas ese día (no creadas ese día). Misma función que Producción y dashboard.
    // Si el reparto por día falla, las unidades usan lo acumulado por fecha de creación y lo avisan.
    // #885: la misma lectura valora «Entregado hoy». Sin ella no hay una cifra verificable de lo que salió:
    // el cierre falla (la pantalla muestra «No se pudo cargar» y nada se guarda) en vez de inventar una venta.
    let unidadesError = false
    let errorEntregas: unknown = null
    const detalleDia = await detalleUnidadesEntregadasDelDia(prisma, { desde: startOfDay, hasta: endOfDay }).catch((err: unknown) => {
      unidadesError = true
      errorEntregas = err
      logger.error({ err, fechaStr }, 'cierre: no se pudo repartir las unidades por día de entrega')
      return null
    })
    const unidades = detalleDia?.unidades ?? (() => {
      const acumulados = pedidos.map(unidadesFisicasEntregadas)
      return {
        agua: acumulados.reduce((t, p) => t + p.agua, 0),
        hielo: acumulados.reduce((t, p) => t + p.hielo, 0),
        botellon: acumulados.reduce((t, p) => t + p.botellon, 0),
        bolsaAgua: acumulados.reduce((t, p) => t + p.bolsaAgua, 0),
        bolsaHielo: acumulados.reduce((t, p) => t + p.bolsaHielo, 0),
        aproximados: [],
      }
    })()
    if (!detalleDia) throw new Error('CIERRE_ENTREGADO_NO_VERIFICABLE', { cause: errorEntregas })
    const valorEntregado = await leerVentasEntregadasDiaPorPedido(prisma, { start: startOfDay, end: endOfDay }, detalleDia)
    // #885: una nota corrige una entrega anterior si su pedido tuvo alguna entrega antes del inicio del día.
    const idsNotas = [...new Set(notasCredito.map(n => n.pedidoId))]
    const eventosNotas = idsNotas.length ? await leerEntregasConsulta(prisma, { ids: idsNotas }) : []
    const pedidosEntregadosAntes = new Set<string>(eventosNotas.filter(e => e.fecha < startOfDay).map(e => e.pedidoId))
    for (const n of notasCredito) if (n.pedido.entregadoAt && n.pedido.entregadoAt < startOfDay) pedidosEntregadosAntes.add(n.pedidoId)
    const entregado = resumirEntregadoCierre({
      porPedidoCentavos: valorEntregado.porPedidoCentavos,
      pedidosDelDia: new Set(pedidos.map(p => p.id)),
      notas: notasCredito.map(n => ({ pedidoId: n.pedidoId, monto: n.monto, reduccionComercial: n.reduccionComercial !== null })),
      pedidosEntregadosAntes,
    })
    const { totalVentas, totalNotasCredito: totalNC } = entregado
    // #885: unidades que salieron hoy y no se pudieron valorar (se avisan; no bloquean el cierre).
    const unidadesSinPrecio = new Map<string, number>()
    for (const l of detalleDia.detalle) {
      if (l.cantidad > 0 && valorEntregado.pedidosSinPrecio.has(l.pedidoId))
        unidadesSinPrecio.set(l.pedidoId, (unidadesSinPrecio.get(l.pedidoId) ?? 0) + l.cantidad)
    }
    const numerosSinPrecio = unidadesSinPrecio.size ? await prisma.pedido.findMany({
      where: { id: { in: [...unidadesSinPrecio.keys()] } }, select: { id: true, numero: true }, orderBy: { numero: 'asc' },
    }) : []
    const entregadoSinPrecio = numerosSinPrecio.map(p => ({ pedidoId: p.id, numero: p.numero, unidades: unidadesSinPrecio.get(p.id) ?? 0 }))
    const aguaVendida = unidades.agua
    const hieloVendido = unidades.hielo
    const botellonVendido = unidades.botellon
    const bolsaAguaVendida = unidades.bolsaAgua
    const bolsaHieloVendida = unidades.bolsaHielo
    const unidadesAproximadas = unidades.aproximados

    // #513: el Abono espejo de pagar-fiado ya está en `cobroVentasHoy` (su Pago); no se cuenta dos veces.
    const abonos = await resumirAbonosDelDia(prisma, startOfDay, endOfDay)
    const cobroCartera = abonos.total
    // #570: abonos de deudas de trabajadores recibidos hoy. Solo el efectivo entra a la caja; se informan aparte de los de clientes.
    const abonosDeuda = await leerAbonosDeudaDelDia(prisma, startOfDay, endOfDay)
    // #745: BONO aplica crédito previamente recibido; permanece en `bono` para auditoría,
    // pero nunca se vuelve a sumar a dinero recibido ni al neto del cierre.
    const cobroVentasHoy = efectivo + transferencia + nequi + daviplata
    // #601/#745: caja física y medios bancarios reciben dinero nuevo; BONO no es digital.
    const cobroCarteraEfectivo = abonos.totalEfectivo
    const cobroEfectivoHoy = efectivo + cobroCarteraEfectivo
    // #1142: `cobroVentasHoy` incluye los pagos digitales que nacen `REPORTADO` y
    // que nadie ha cruzado aún contra el extracto. Presentarlos como dinero del
    // día hace que la pantalla afirme «llegó a la cuenta» de un cobro que ella
    // misma marca como pendiente. Se separa lo confirmado de lo que no lo está:
    // la cifra confirmada es la que se puede llamar «cobrado»; el resto se
    // informa aparte y NUNCA se suma a ella.
    // Ojo: los métodos nacen `CONFIRMADO` o `REPORTADO` según
    // `METODOS_REQUIEREN_CONFIRMACION` (ADR-PAGO-REPORTADO-CONFIRMADO-001 §2),
    // así que aquí no se asume nada por el método: se lee el estado real.
    const cobroDigitalHoy = (cobroVentasHoy - efectivo) + (cobroCartera - cobroCarteraEfectivo)
    const { confirmado: cobroConfirmadoHoy, porConfirmar: cobroPorConfirmarHoy } = separarPorConfirmacion(
      pagosCapturadosHoy.map((pg) => ({ metodo: pg.metodo, monto: pg.monto, confirmacion: pg.confirmacion })),
    )

    // ADR-PAGO-REPORTADO-CONFIRMADO-001 §6: desglose INFORMATIVO de pagos aún
    // REPORTADO capturados HOY (incluye BONO informativo). No altera netoCaja:
    // esta magnitud excluye expresamente la aplicación de crédito.
    const porConfirmar = {
      ...buildPorConfirmar(pagosReportadosHoyRaw, reportadosDiasPreviosAgg),
      // #631: detalle para listar pedido, cliente, factura y fecha de cada pago.
      detalleHoy: detallarPorConfirmar(pagosReportadosHoyRaw),
      detalleDiasPrevios: detallarPorConfirmar(reportadosDiasPreviosRaw),
    }
    // #631: de dónde viene lo cobrado (origen × medio) y a quién se fió; no cambia ninguna cifra, solo la explica.
    // #796: venta del día vs. cartera por la fecha de ENTREGA (no la de creación del pedido).
    const clasificados = await clasificarCobrosDePedidos(prisma, pagosCapturadosHoy.map((pg) => pg.pedidoId))
    const desgloseCobros = desglosarCobros(
      pagosCapturadosHoy.map((pg) => {
        const c = clasificados.porCobro.get(pg.id)
        return {
          metodo: pg.metodo, monto: pg.monto, pedidoFecha: pg.pedido.fecha, pedidoNumero: pg.pedido.numero, pedidoId: pg.pedidoId,
          evidenciaReporte: { id: pg.id, cliente: pg.pedido.cliente ? getPedidoClienteDisplay({
            clienteId: pg.pedido.clienteId, nombreCli: pg.pedido.cliente.nombre, apellidoCli: pg.pedido.cliente.apellido,
            negocioId: pg.pedido.negocioId, nombreNegocioCli: pg.pedido.negocio?.nombre,
          }).nombrePrincipal : 'Sin cliente', fecha: pg.createdAt.toISOString(), confirmacion: pg.confirmacion ?? null },
          ...(c ? { clasificacion: { ventaDiaCentavos: c.ventaDiaCentavos, carteraCentavos: c.carteraCentavos, aproximado: c.aproximado } } : {}),
        }
      }),
      startOfDay, endOfDay, abonos, cobroVentasHoy + cobroCartera,
      // #885: separa el pago por adelantado (producto que aún no sale) del cobro de lo entregado hoy.
      { entregadoHoyPorPedidoCentavos: valorEntregado.porPedidoCentavos, pedidosSinPrecio: valorEntregado.pedidosSinPrecio, detalleReporte: true },
    )
    const ajustesGastos = await ultimasCorreccionesGastos(prisma, { id: { in: gastosLista.map(g => g.id) } })
    const gastosProyectados = gastosLista.map(g => proyectarGasto(g, ajustesGastos))
    const gastosDelDia = listarGastosDelDia(gastosProyectados)
    const gastosPorMedio = resumirGastosPorMedio(gastosDelDia)
    const categoriasGastos = new Map<string, { centavos: number; cantidad: number }>()
    for (const gasto of gastosDelDia) {
      const actual = categoriasGastos.get(gasto.categoria) ?? { centavos: 0, cantidad: 0 }
      actual.centavos += Math.round(gasto.monto * 100)
      actual.cantidad++
      categoriasGastos.set(gasto.categoria, actual)
    }

    const facturasPagadas = facturas.filter(f => f.estado === EstadoFactura.PAGADA)
    const facturasParcial = facturas.filter(f => f.estado === EstadoFactura.PARCIAL)
    const facturasPorCobrar = facturas.filter(f => f.estado === EstadoFactura.EMITIDA)
    const facturasAnuladas = facturas.filter(f => f.estado === EstadoFactura.ANULADA)

    // #1029 HU-04 (maquetas aprobadas 15-dic): por tipo de venta se cuenta lo que SALIÓ hoy, con la
    // misma base de «Entregado hoy», aunque el pedido se haya creado otro día.
    const origenPorPedido = new Map<string, string>(pedidos.map(p => [p.id, p.origen]))
    const faltanOrigen = [...valorEntregado.porPedidoCentavos.keys()].filter(id => !origenPorPedido.has(id))
    if (faltanOrigen.length) {
      for (const p of await prisma.pedido.findMany({ where: { id: { in: faltanOrigen } }, select: { id: true, origen: true } }))
        origenPorPedido.set(p.id, p.origen)
    }
    const ventasPorOrigen = entregadoPorOrigen(valorEntregado.porPedidoCentavos, origenPorPedido)

    const status = embarquesAbiertos.length > 0 ? 'INCOMPLETO' : 'COMPLETO'

    // Transformar ProduccionItem a campos planos para el response (backward compat).
    // #645: con varias producciones el día es uno solo: stock inicial = el de la primera, producido y pérdidas = suma,
    // conteo final = el de la última registrada (es el conteo del día).
    const sumaItems = (producto: string, campo: 'producido' | 'rotas' | 'filtradas' | 'consumoInterno' | 'comSellador') =>
      produccion.reduce((t, p) => t + p.items.filter(i => i.producto === producto).reduce((s2, i) => s2 + Number(i[campo] ?? 0), 0), 0)
    const primera = produccion[0]
    const ultima = produccion[produccion.length - 1]
    const itemDe = (p: typeof primera | undefined, producto: string) => p?.items.find(i => i.producto === producto)
    // #1029 HU-03-B: el inventario final es el último conteo menos lo que salió de la fábrica después de contar, más lo
    // que volvió. Hasta ahora (o el fin del día si ya pasó). Sin salidas ni entradas es el conteo, como antes.
    const ahoraInventario=new Date()
    const hastaInventario = new Date(Math.min(+ahoraInventario, endOfDay.getTime()))
    const inventario = await calcularInventarioCierre(prisma, produccion, hastaInventario)
    // Ajustes de la revisión de casos que entraron en este día (entran sumando al esperado, no cambian el inicial).
    const aj = await ajustesInventarioEntre(prisma, { desde: startOfDay, hasta: endOfDay })
    const ajustesInventario = { agua: aj.PACA_AGUA, hielo: aj.PACA_HIELO, botellon: aj.BOTELLON }
    // #1029: desglose de ubicación exclusivamente en GET de un día abierto.
    // No se introduce en el snapshot/POST ni cambia los campos de fábrica.
    const inicialDetallado=incluirUbicaciones?await resolverStockInicialDetallado(prisma,startOfDay):undefined
    const stockInicialSugerido=inicialDetallado?{
      stockIniAgua:inicialDetallado.stockIniAgua,stockIniHielo:inicialDetallado.stockIniHielo,stockIniBotellon:inicialDetallado.stockIniBotellon,
      ...(inicialDetallado.incertidumbreFisica?.length?{incertidumbreFisica:inicialDetallado.incertidumbreFisica}:{}),
      ...(inicialDetallado.incertidumbreProduccion?{incertidumbreProduccion:inicialDetallado.incertidumbreProduccion}:{}),
    }:undefined
    let ubicaciones:Awaited<ReturnType<typeof leerInventarioUbicaciones>>=undefined
    if(inicialDetallado){
      const clave={PACA_AGUA:'agua',PACA_HIELO:'hielo',BOTELLON:'botellon'} as const
      const aproximadas=new Set<ProductoInventario>(PRODUCTOS_INVENTARIO.filter(p=>unidadesAproximadas.some(a=>a.unidades[clave[p]]>0)))
      // El vínculo actual/ausente no demuestra el origen de una entrega
      // antigua. Si falta su procedencia, no proclamar cuadre por ubicación.
      const origenIncierto=new Set<ProductoInventario>(PRODUCTOS_INVENTARIO.filter(p=>detalleDia.detalle.some(l=>l.producto===p&&origenSalidaArqueo(l)===undefined&&l.cantidad>0)))
      const entregasPorGestion=Object.fromEntries(PRODUCTOS_INVENTARIO.map(p=>{
        const origen={pedidos:0,embarques:0,sinIndicar:0}
        for(const l of detalleDia.detalle)if(l.producto===p&&l.cantidad>0){
          const clave=l.origenGestion==='PEDIDOS'?'pedidos':l.origenGestion==='EMBARQUES'?'embarques':'sinIndicar'
          origen[clave]+=l.cantidad
        }
        return [p,origen]
      })) as Record<ProductoInventario,{pedidos:number;embarques:number;sinIndicar:number}>
      const perdida=(p:string)=>sumaItems(p,'filtradas')+sumaItems(p,'rotas')+sumaItems(p,'consumoInterno')
      ubicaciones=await leerInventarioUbicaciones(prisma,{fecha:fechaStr,corte:hastaInventario,inventario,inicial:inicialDetallado,aproximadas,origenIncierto,entregasPorGestion,
        esperado:{
          PACA_AGUA:inicialDetallado.stockIniAgua+sumaItems('PACA_AGUA','producido')-aguaVendida-perdida('PACA_AGUA')+ajustesInventario.agua,
          PACA_HIELO:inicialDetallado.stockIniHielo+sumaItems('PACA_HIELO','producido')-hieloVendido-perdida('PACA_HIELO')+ajustesInventario.hielo,
          BOTELLON:inicialDetallado.stockIniBotellon+sumaItems('BOTELLON','producido')-botellonVendido+ajustesInventario.botellon,
        }},startOfDay,endOfDay,ahoraInventario)
    }
    const produccionFlat = primera
      ? {
          ...primera,
          items: undefined,
          trabajador: undefined,
          stockIniAgua: itemDe(primera, 'PACA_AGUA')?.stockIni ?? 0,
          stockIniHielo: itemDe(primera, 'PACA_HIELO')?.stockIni ?? 0,
          prodAgua: sumaItems('PACA_AGUA', 'producido'),
          prodHielo: sumaItems('PACA_HIELO', 'producido'),
          // #1207: sin conteo final («Aún no se cuenta») queda null, no 0: el cierre pide completarlo en Producción.
          // #1029 HU-03-B: el inventario final es el calculado; el conteo tal cual queda en `stockFinContado*`.
          stockFinAgua: inventario.PACA_AGUA?.valor ?? itemDe(ultima, 'PACA_AGUA')?.stockFinFisico ?? null,
          stockFinHielo: inventario.PACA_HIELO?.valor ?? itemDe(ultima, 'PACA_HIELO')?.stockFinFisico ?? null,
          stockFinContadoAgua: itemDe(ultima, 'PACA_AGUA')?.stockFinFisico ?? null,
          stockFinContadoHielo: itemDe(ultima, 'PACA_HIELO')?.stockFinFisico ?? null,
          // #645: pérdidas del día (filtradas, merma = rotas, consumo interno) por producto
          filtradasAgua: sumaItems('PACA_AGUA', 'filtradas'),
          rotasAgua: sumaItems('PACA_AGUA', 'rotas'),
          consumoInternoAgua: sumaItems('PACA_AGUA', 'consumoInterno'),
          filtradasHielo: sumaItems('PACA_HIELO', 'filtradas'),
          rotasHielo: sumaItems('PACA_HIELO', 'rotas'),
          consumoInternoHielo: sumaItems('PACA_HIELO', 'consumoInterno'),
          botellonesLlenados: sumaItems('BOTELLON', 'producido'),
          // #618: inventario de botellones llenos: inicial de la primera producción, conteo final de la última
          stockIniBotellon: itemDe(primera, 'BOTELLON')?.stockIni ?? 0,
          stockFinBotellon: inventario.BOTELLON?.valor ?? itemDe(ultima, 'BOTELLON')?.stockFinFisico ?? 0,
          comSelladorAgua: sumaItems('PACA_AGUA', 'comSellador'),
          comSelladorHielo: sumaItems('PACA_HIELO', 'comSellador'),
          comSelladorBotellon: sumaItems('BOTELLON', 'comSellador'),
          comSellTotal: produccion.reduce((t, p) => t + p.items.reduce((s2, i) => s2 + Number(i.comSellador || 0), 0), 0),
          // Comisiones de repartidor viven en Produccion.comRepartTotal
          // (son agregación de Pedidos entregados por ese trabajador, no por item)
          comRepartidorAgua: 0,
          comRepartidorHielo: 0,
          comRepartTotal: produccion.reduce((t, p) => t + Number(p.comRepartTotal), 0),
        }
      : null
    // #645: una fila por producción registrada, para listarlas y corregirlas desde el cierre
    const produccionesDelDia = produccion.map(p => ({
      id: p.id,
      turno: p.turno,
      trabajadorId: p.trabajadorId,
      trabajador: p.trabajador.nombre,
      prodAgua: itemDe(p, 'PACA_AGUA')?.producido ?? 0,
      prodHielo: itemDe(p, 'PACA_HIELO')?.producido ?? 0,
      botellonesLlenados: itemDe(p, 'BOTELLON')?.producido ?? 0,
    }))

    // El corte de efectivo incluye la base del mismo snapshot de lectura.
    const baseArqueo = await leerBaseDelDia(prisma, fechaStr)
    const gastosEditados = gastosLista.filter(g => g.version > 0).map(g => g.id)
    const cambiosGastos = gastosEditados.length ? cambiosMonetariosGastos(await prisma.historial.findMany({
      where: { entidad: 'Gasto', registroId: { in: gastosEditados }, accion: { in: ['UPDATE', 'DELETE'] } },
      select: { id: true, datos: true },
    })) : []
    const huellaEfectivo = huellaEfectivoCierre({
      fecha: fechaStr, base: baseArqueo, pagos: pagosCapturadosHoy,
      abonos: abonos.detalle.abonos, correcciones: abonos.detalle.correcciones,
      abonosDeuda: abonosDeuda.abonos, gastos: gastosProyectados, cambiosGastos, comisiones: comisionesAuto.pagosCaja,
    })
    return {
      status,
      embarquesPendientes: embarquesAbiertos.map(e => ({
        id: e.id,
        numero: e.numero,
        repartidor: e.trabajador?.nombre,
      })),
      cierre: {
        huellaEfectivo,
        baseArqueo: baseArqueo ? { valor: baseArqueo.valor, actualizadaAt: baseArqueo.actualizadaAt.toISOString() } : null,
        // Financiero
        numPedidos: pedidos.length,
        totalVentas,
        cobrado,
        cobroVentasHoy,
        cobroCartera,
        cobroCarteraEfectivo,
        abonosDeudaEfectivo: abonosDeuda.efectivo,
        abonosDeudaOtrosMedios: abonosDeuda.otrosMedios,
        abonosDeuda: abonosDeuda.abonos,
        cobroEfectivoHoy,
        cobroDigitalHoy,
        // #1142: lo que se puede llamar «cobrado» (verificado) y lo que sigue sin
        // verificar. `cobroVentasHoy` se conserva por compatibilidad con el
        // histórico y el reporte impreso, pero la UI ya no lo presenta como
        // dinero recibido.
        cobroConfirmadoHoy,
        cobroPorConfirmarHoy,
        abonosIndependientes: abonos.abonosIndependientes,
        ajustesDeCobros: abonos.ajustesDeCobros,
        fiado,
        parcialesPorConciliar: pedidos.filter(p => importesEntregaPedido({ ...p, exigible: exigibles.get(p.id) ?? 0 }).porConciliar)
          .map(p => ({ pedidoId: p.id, numero: p.numero })),
        totalNotasCredito: totalNC,
        // #885 / #1029 HU-01: `totalVentas` es «Entregado hoy» (lo que salió hoy, por fecha de entrega).
        // La marca distingue estos cierres de los guardados con la regla anterior (por fecha del pedido).
        reglaVentas: 'ENTREGA' as const,
        entregadoPedidosDelDia: entregado.entregadoPedidosDelDia,
        entregadoPedidosAnteriores: entregado.entregadoPedidosAnteriores,
        notasCreditoEntregasAnteriores: entregado.notasCreditoEntregasAnteriores,
        notasCreditoSinAjusteVentas: entregado.notasCreditoSinAjusteVentas,
        // Pedidos creados hoy que aún no salen (no suman). Informativo.
        pendientePedidosDelDia: Math.max(0, Math.round((ventas.valorComercialPedidosDelDia - ventas.ventasDePedidosDelDia) * 100) / 100),
        entregadoSinPrecio,
        // Desglose por precio y canal de lo entregado (lo guarda el cierre para el Reporte Jefes, #1183).
        entregadoPorPrecio: { desglose: valorEntregado.desglose, sinPrecio: valorEntregado.sinPrecio },
        ventasDePedidosDelDia: ventas.ventasDePedidosDelDia,
        valorComercialPedidosDelDia: ventas.valorComercialPedidosDelDia,

        // ADR-PAGO-REPORTADO-CONFIRMADO-001 §6 — informativo, no altera netoCaja.
        porConfirmar,
        desgloseCobros,
        fiadosDelDia,
        gastosDelDia,
        // #646: cuáles son los abonos y las correcciones de cobros del día.
        abonosDelDia: abonos.detalle ?? { abonos: [], correcciones: [] },

        // Métodos de pago
        efectivo,
        // #1145: parte del efectivo cobrado que el repartidor recibió en la calle y que
        // puede no estar todavía en el cajón. Se publica para no presentar «debe haber»
        // como exacto. `null` nunca: 0 significa «todo se cobró en oficina».
        efectivoEnReparto,
        transferencia,
        nequi,
        daviplata,
        bono,

        // #1029 HU-04: entregado hoy por tipo de venta (suma igual a «Entregado hoy»).
        ventasPorOrigen,
        reglaVentasPorOrigen: 'ENTREGA' as const,

        // Facturas
        facturasEmitidas: facturas.length,
        facturasPagadasCount: facturasPagadas.length,
        facturasPagadasTotal: facturasPagadas.reduce((s, f) => s + Number(f.total), 0),
        facturasPorCobrarCount: facturasPorCobrar.length,
        facturasPorCobrarTotal: facturasPorCobrar.reduce((s, f) => s + Number(f.saldo), 0),
        facturasParcialCount: facturasParcial.length,
        facturasParcialTotal: facturasParcial.reduce((s, f) => s + Number(f.saldo), 0),
        facturasAnuladasCount: facturasAnuladas.length,
        facturas: facturas.map(f => ({
          numero: f.numero,
          cliente: f.cliente?.nombre,
          total: Number(f.total),
          saldo: Number(f.saldo),
          estado: f.estado,
        })),

        // Gastos
        ...gastosPorMedio,
        gastosPorCategoria: Array.from(categoriasGastos, ([categoria, g]) => ({
          categoria, total: g.centavos / 100, cantidad: g.cantidad,
        })).sort((a, b) => a.categoria.localeCompare(b.categoria)),

        // Embarques
        embarques: embarquesDetalle.map(e => ({
          numero: e.numero,
          repartidor: e.trabajador?.nombre,
          ruta: e.ruta?.nombre,
          pacasAgua: e.pacasAgua,
          pacasHielo: e.pacasHielo,
          devueltasAgua: e.devueltasAgua,
          devueltasHielo: e.devueltasHielo,
          rotasAgua: e.rotasAgua,
          rotasHielo: e.rotasHielo,
          estado: e.estado,
        })),

        // Pedidos perdidos
        pedidosCanceladosCount: pedidosCancelados.length,
        pedidosCanceladosTotal: pedidosCancelados.reduce((s, p) => s + Number(p.total), 0),
        pedidosNoEntregadosCount: pedidosNoEntregados.length,
        pedidosNoEntregadosTotal: pedidosNoEntregados.reduce((s, p) => s + Number(p.total), 0),
        pedidosAnuladosCount: pedidosAnulados.length,
        pedidosAnuladosTotal: pedidosAnulados.reduce((s, p) => s + Number(p.total), 0),

        // Clientes
        clientesNuevos,

        // Descuentos
        descuentosRepartidorTotal: descuentos.reduce((s, d) => s + Number(d.monto), 0),
        descuentosRepartidorCount: descuentos.length,
        descuentos: descuentos.map(d => ({
          monto: Number(d.monto),
          motivo: d.motivo,
          repartidor: d.trabajador?.nombre,
        })),

        // Cierre
        netoCaja: null,

        // Stock
        aguaVendida,
        hieloVendido,
        botellonVendido,
        bolsaAguaVendida,
        bolsaHieloVendida,
        unidadesAproximadas,
        unidadesError,
        produccion: produccionFlat,
        producciones: produccionesDelDia,
        // #1029 HU-03-B: de dónde sale el inventario final de cada producto y los ajustes de revisión del día.
        inventario,
        ajustesInventario,
        // #545: stock inicial a mostrar cuando el día aún no tiene producción registrada
        // #668: para un cierre atrasado, solo cierres anteriores a la fecha que se cierra (no el último que exista).
        stockInicialSugerido: stockInicialSugerido ?? await resolverStockInicial(prisma, startOfDay),
        ...(ubicaciones?{inventarioUbicaciones:ubicaciones}:{}),
        // #644: sueldos fijos con fecha de pago cumplida y sin pagar
        // #1029 HU-06 parte 2: cada sueldo trae el saldo de redondeo del trabajador (para el botón «Pagar $X» y su chip).
        sueldosQueTocan: await sueldosConSaldoRedondeo(prisma, await sueldosPendientesAl(prisma, fechaStr)),
        comisionesAuto: {
          sellador: comisionesAuto.sellador,
          selladores: comisionesAuto.selladores,
          pagadoRepartidores: comisionesAuto.pagadoRepartidores,
          pagadoRepartidoresOtrosMedios: comisionesAuto.pagadoRepartidoresOtrosMedios,
          total: comisionesAuto.total,
          pagosCaja: comisionesAuto.pagosCaja,
          pagosSinFechaVerificada: comisionesAuto.pagosSinFechaVerificada,
          repartidores: comisionesAuto.repartidores.map((r) => ({
            trabajadorId: r.trabajadorId, nombre: r.nombre, total: r.total, pagado: r.pagado, pendiente: r.pendiente,
            entregasAgua: r.entregasAgua, entregasHielo: r.entregasHielo, entregasBotellon: r.entregasBotellon,
            comAgua: r.comAgua, comHielo: r.comHielo, comBotellon: r.comBotellon,
            tarifas: r.tarifas, porOrigen: r.porOrigen, fuentes: r.fuentes, revisiones: r.revisiones,
            // #1029 HU-06: saldo de redondeo y lo entregado (lo guarda el cierre para el Reporte Jefes).
            redondeo: r.redondeo,
          })),
        },

        // Fecha
        fecha: fechaStr,

        // Arqueo
        arqueo: null,
        totalContado: null,
        diferenciaArqueo: null,

        // Cierre metadata
        horaCierre: null,

        // Post-cierre transactions
        postCierre: null,
      },
    }
}

/** #1029 HU-06 parte 2: agrega a cada sueldo pendiente el saldo de redondeo vigente del trabajador (pesos; positivo: a su favor). */
async function sueldosConSaldoRedondeo<T extends { trabajadorId: string }>(prisma: Prisma.TransactionClient, sueldos: T[]): Promise<(T & { saldoRedondeo: number })[]> {
  if (sueldos.length === 0) return []
  const saldos = await saldosRedondeoCentavos(prisma, [...new Set(sueldos.map((s) => s.trabajadorId))])
  return sueldos.map((s) => ({ ...s, saldoRedondeo: (saldos.get(s.trabajadorId) ?? 0) / 100 }))
}
