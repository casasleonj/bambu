import { Prisma, EstadoEntrega, EstadoFactura, MetodoPago } from '@prisma/client'
import { sueldosPendientesAl } from '@/lib/sueldos-pendientes'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { whereEmbarquesPendientesCierreDia } from '@/lib/cierre-dia-embarques'
import { comisionesDelCierre } from '@/lib/comision-pagada'
import { resumirAbonosDelDia } from '@/lib/cobro-cartera'
import { resumirVentasCierre } from '@/lib/cierre-totales'
import { logger } from '@/lib/logger'
import { unidadesEntregadasDelDia, unidadesFisicasEntregadas } from '@/lib/unidades-entregadas-dia'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { PAGO_DE_PEDIDO_VIGENTE } from '@/lib/pago-confirmacion'
import { desglosarCobros, detallarPorConfirmar, listarFiadosDelDia, listarGastosDelDia } from '@/lib/cierre-desglose-cobros'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { clasificarCobrosDePedidos } from '@/lib/cobro-clasificacion-db'
import { valorEntregadoPedidoCentavos, importesEntregaPedido } from '@/lib/valor-entregado-pedido'
import { leerVentasEntregadasDia } from '@/modules/dashboard/infrastructure/ventas-entregadas.repository'
import { separarPorConfirmacion } from '@/lib/cierre-cobro-confirmado'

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
export async function construirResumenCierre(prisma: Prisma.TransactionClient, fechaStr: string) {
  const startOfDay = startOfDayInBogota(fechaStr)
  const endOfDay = new Date(startOfDay.getTime() + 86_400_000)
  const dateRange = { gte: startOfDay, lt: endOfDay }
    const [
      embarquesAbiertos,
      pedidos,
      produccion,
      gastosAgg,
      notasCredito,
      facturas,
      gastosDetalle,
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
        orderBy: { createdAt: 'asc' },
      }),
      prisma.gasto.aggregate({
        where: { fecha: dateRange },
        _sum: { monto: true },
      }),
      prisma.notaCredito.findMany({ where: { fecha: dateRange }, include: { pedido: { select: { fecha: true } } } }),
      prisma.factura.findMany({
        where: { fecha: dateRange },
        include: { cliente: { select: { nombre: true } } },
      }),
      prisma.gasto.groupBy({
        by: ['categoria'],
        where: { fecha: dateRange },
        orderBy: { categoria: 'asc' },
        _sum: { monto: true },
        _count: true,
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
        select: { id: true, pedidoId: true, metodo: true, monto: true, confirmacion: true, recibidoPorId: true, pedido: { select: { fecha: true, numero: true } } },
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
        select: { id: true, categoria: true, descripcion: true, monto: true, fecha: true, responsable: true, embarqueId: true, trabajadorId: true, esPagoPersonal: true, createdBy: { select: { nombre: true, username: true } } },
        orderBy: [{ fecha: 'asc' }, { id: 'asc' }],
      }),
    ])

    // #499: comisiones del día calculadas por el servidor (repartidores con lo pagado/pendiente + sellador).
    const comisionesAuto = await comisionesDelCierre(prisma, fechaStr, startOfDay, endOfDay)

    // #1144 · criterio 2: «ambas pantallas leen una sola fuente para "entregado en la
    // fecha": cantidad efectivamente entregada × precio aplicado a esa entrega, sin
    // importar cuándo se creó el pedido ni cuándo se pagó.»  AB-0011 (VIGENTE) lo
    // refuerza: «Cierre y Dashboard comparten valorEntregadoPedidoCentavos».
    //
    // Antes el cierre sumaba `valorEntregadoPedidoCentavos` de los pedidos CREADOS esa
    // fecha: un pedido del lunes con 10 de 20 entregadas el martes ponía sus $46.000 el
    // lunes, y el Dashboard los $23.000. Esa era la brecha de $198.600.
    //
    // Se reutiliza la lectura del Dashboard (`leerVentasEntregadasDia`) en vez de
    // duplicar la fórmula. Si falla, se conserva el cálculo anterior y se avisa: el
    // cierre no se cae por un problema de reparto por día.
    let ventasEntregadasError = false
    const entregadoDelDia = await leerVentasEntregadasDia(prisma, { start: startOfDay, end: endOfDay })
      .catch((err) => {
        ventasEntregadasError = true
        logger.error({ err, fechaStr }, 'cierre: no se pudo leer las ventas entregadas del día (#1144)')
        return null
      })

    // Al cambiar la base de ventas, la base de notas de crédito tiene que cambiar con
    // ella: una nota sobre un pedido de otro día YA NO se resta, porque esa entrega
    // nunca entró en las ventas de hoy. Restarla aquí sería descontar dos veces una
    // venta que no se contó. El desglose de la pantalla exige que estas tres cifras
    // sean de la misma base, así que se mueven las tres juntas.
    const ventas = resumirVentasCierre(pedidos, entregadoDelDia ? [] : notasCredito, startOfDay)
    if (entregadoDelDia) {
      ventas.totalVentas = entregadoDelDia.total
      ventas.ventasDePedidosDelDia = entregadoDelDia.total
      ventas.valorComercialPedidosDelDia = entregadoDelDia.total
      ventas.notasCreditoVentasAnteriores = 0
    }
    const { totalVentas, totalNotasCredito: totalNC } = ventas
    const cobrado = pedidos.reduce((acc, p) => acc + Number(p.totalPagado), 0)
    const exigibles = await leerExigibles(prisma, { id: { in: pedidos.map(p => p.id) } })
    const fiado = pedidos.reduce((acc, p) => acc + Math.round((exigibles.get(p.id) ?? 0) * 100), 0) / 100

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
    // Si el reparto por día falla, el cierre no se cae: usa lo acumulado por fecha de creación y lo avisa.
    let unidadesError = false
    const unidades = await unidadesEntregadasDelDia(prisma, { desde: startOfDay, hasta: endOfDay }).catch((err) => {
      unidadesError = true
      logger.error({ err, fechaStr }, 'cierre: no se pudo repartir las unidades por día de entrega')
      const acumulados = pedidos.map(unidadesFisicasEntregadas)
      return {
        agua: acumulados.reduce((t, p) => t + p.agua, 0),
        hielo: acumulados.reduce((t, p) => t + p.hielo, 0),
        botellon: acumulados.reduce((t, p) => t + p.botellon, 0),
        bolsaAgua: acumulados.reduce((t, p) => t + p.bolsaAgua, 0),
        bolsaHielo: acumulados.reduce((t, p) => t + p.bolsaHielo, 0),
        aproximados: [],
      }
    })
    const aguaVendida = unidades.agua
    const hieloVendido = unidades.hielo
    const botellonVendido = unidades.botellon
    const bolsaAguaVendida = unidades.bolsaAgua
    const bolsaHieloVendida = unidades.bolsaHielo
    const unidadesAproximadas = unidades.aproximados

    // #513: el Abono espejo de pagar-fiado ya está en `cobroVentasHoy` (su Pago); no se cuenta dos veces.
    const abonos = await resumirAbonosDelDia(prisma, startOfDay, endOfDay)
    const cobroCartera = abonos.total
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
          metodo: pg.metodo, monto: pg.monto, pedidoFecha: pg.pedido.fecha, pedidoNumero: pg.pedido.numero,
          ...(c ? { clasificacion: { ventaDiaCentavos: c.ventaDiaCentavos, carteraCentavos: c.carteraCentavos, aproximado: c.aproximado } } : {}),
        }
      }),
      startOfDay, endOfDay, abonos, cobroVentasHoy + cobroCartera,
    )
    const fiadosDelDia = listarFiadosDelDia(pedidos.map(p => ({ ...p, exigible: exigibles.get(p.id) ?? 0 })))
    const gastosDelDia = listarGastosDelDia(gastosLista)

    const facturasPagadas = facturas.filter(f => f.estado === EstadoFactura.PAGADA)
    const facturasParcial = facturas.filter(f => f.estado === EstadoFactura.PARCIAL)
    const facturasPorCobrar = facturas.filter(f => f.estado === EstadoFactura.EMITIDA)
    const facturasAnuladas = facturas.filter(f => f.estado === EstadoFactura.ANULADA)

    const porOrigen = new Map<string, { origen: string; centavos: number; count: number }>()
    for (const p of pedidos) {
      const fila = porOrigen.get(p.origen) ?? { origen: p.origen, centavos: 0, count: 0 }
      fila.centavos += valorEntregadoPedidoCentavos(p)
      fila.count++
      porOrigen.set(p.origen, fila)
    }
    const ventasPorOrigen = [...porOrigen.values()].sort((a, b) => a.origen.localeCompare(b.origen))
      .map(v => ({ origen: v.origen, total: v.centavos / 100, count: v.count }))

    const status = embarquesAbiertos.length > 0 ? 'INCOMPLETO' : 'COMPLETO'

    // Transformar ProduccionItem a campos planos para el response (backward compat).
    // #645: con varias producciones el día es uno solo: stock inicial = el de la primera, producido y pérdidas = suma,
    // conteo final = el de la última registrada (es el conteo del día).
    const sumaItems = (producto: string, campo: 'producido' | 'rotas' | 'filtradas' | 'consumoInterno' | 'comSellador') =>
      produccion.reduce((t, p) => t + p.items.filter(i => i.producto === producto).reduce((s2, i) => s2 + Number(i[campo] ?? 0), 0), 0)
    const primera = produccion[0]
    const ultima = produccion[produccion.length - 1]
    const itemDe = (p: typeof primera | undefined, producto: string) => p?.items.find(i => i.producto === producto)
    const produccionFlat = primera
      ? {
          ...primera,
          items: undefined,
          trabajador: undefined,
          stockIniAgua: itemDe(primera, 'PACA_AGUA')?.stockIni ?? 0,
          stockIniHielo: itemDe(primera, 'PACA_HIELO')?.stockIni ?? 0,
          prodAgua: sumaItems('PACA_AGUA', 'producido'),
          prodHielo: sumaItems('PACA_HIELO', 'producido'),
          stockFinAgua: itemDe(ultima, 'PACA_AGUA')?.stockFinFisico ?? 0,
          stockFinHielo: itemDe(ultima, 'PACA_HIELO')?.stockFinFisico ?? 0,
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
          stockFinBotellon: itemDe(ultima, 'BOTELLON')?.stockFinFisico ?? 0,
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

    return {
      status,
      embarquesPendientes: embarquesAbiertos.map(e => ({
        id: e.id,
        numero: e.numero,
        repartidor: e.trabajador?.nombre,
      })),
      cierre: {
        // Financiero
        numPedidos: pedidos.length,
        totalVentas,
        cobrado,
        cobroVentasHoy,
        cobroCartera,
        cobroCarteraEfectivo,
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
        ventasDePedidosDelDia: ventas.ventasDePedidosDelDia,
        valorComercialPedidosDelDia: ventas.valorComercialPedidosDelDia,
        notasCreditoVentasAnteriores: ventas.notasCreditoVentasAnteriores,
        notasCreditoSinAjusteVentas: ventas.notasCreditoSinAjusteVentas,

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

        // Ventas por origen
        ventasPorOrigen,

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
        totalGastos: Number(gastosAgg._sum.monto) || 0,
        gastosPorCategoria: gastosDetalle.map(g => ({
          categoria: g.categoria,
          total: Number(g._sum?.monto) || 0,
          cantidad: g._count,
        })),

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
        ventasEntregadasError,
        produccion: produccionFlat,
        producciones: produccionesDelDia,
        // #545: stock inicial a mostrar cuando el día aún no tiene producción registrada
        // #668: para un cierre atrasado, solo cierres anteriores a la fecha que se cierra (no el último que exista).
        stockInicialSugerido: await resolverStockInicial(prisma, startOfDay),
        // #644: sueldos fijos con fecha de pago cumplida y sin pagar
        sueldosQueTocan: await sueldosPendientesAl(prisma, fechaStr),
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
