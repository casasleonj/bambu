/**
 * #630 F1-B2: lectura diagnóstica explícita por IDs en snapshot PostgreSQL.
 * No es descubrimiento global de pedidos por fecha. No conectar consumidores.
 */
import { adaptarCompensaciones630 } from './compensaciones-entregas-630'
import type { Prisma, PrismaClient } from '@prisma/client'
import { adaptarEvidenciaCruda630 } from './evidencia-entregas-630'
import { CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO } from './entrega-fisica-viva'
import { proyectarLineaEntrega630 } from './proyeccion-entregas-630'
import { adaptarVentaNacimiento630 } from './venta-nacimiento-630'
import { unidadesFisicasEntregadas } from './unidades-entregadas-dia'

const movimientoCompensatorioSelect = {
  id: true, embarqueId: true, tipo: true, producto: true, cantidad: true, origen: true, destino: true, createdAt: true,
  _count: { select: { retornos: true, sustitucionRecepcion: true, sustitucionEntrega: true } },
} satisfies Prisma.EmbarqueMovimientoSelect

const MAX_PEDIDOS = 100
export const MAX_PEDIDOS_RANGO_630 = 500
export const MAX_EVIDENCIAS_630 = 10_000
const MAX_EVIDENCIAS = MAX_EVIDENCIAS_630
const PRODUCTOS = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO'] as const

/** El único acceso a BD es lectura. Se rechaza exceso, no se trunca silenciosamente.
 * RepeatableRead fija el snapshot de las consultas de esta llamada.
 * No certifica que los IDs de entrada cubran todas las operaciones de un día. */
export async function consultarProyeccionEntregas630(db: Pick<PrismaClient, '$transaction'>, pedidoIds: readonly string[]) {
  const ids = [...new Set(pedidoIds)].sort()
  if (ids.length > MAX_PEDIDOS || ids.some(id => !id.trim())) throw new Error('ALCANCE_PROYECCION_630_INVALIDO')
  return db.$transaction(tx => leerProyeccionEntregas630(tx, ids), { isolationLevel: 'RepeatableRead' })
}

/** Uso interno: el llamador debe abrir una transacción RepeatableRead. */
export async function leerProyeccionEntregas630(tx: Prisma.TransactionClient, pedidoIds: readonly string[]) {
    const ids = [...new Set(pedidoIds)].sort()
    if (ids.length > MAX_PEDIDOS_RANGO_630 || ids.some(id => !id.trim())) throw new Error('ALCANCE_PROYECCION_630_INVALIDO')
    const [pedidos, auditorias, movimientos, declaraciones, retornos, sustituciones, reducciones, ajustes, precios, anulaciones] = await Promise.all([
      tx.pedido.findMany({
        where: { id: { in: ids } },
        select: {
          id: true, estadoEntrega: true, origen: true, canal: true, fecha: true, entregadoAt: true,
          embarqueOrigenId: true, occurredAt: true, capturedAt: true, serverReceivedAt: true, clasificacionTemporal: true,
          cPacaAguaEnt: true, cPacaHieloEnt: true,
          cBotellonFabEnt: true, cBotellonDomEnt: true, cBolsaAguaEnt: true, cBolsaHieloEnt: true,
          items: { select: { producto: true, cantEntrega: true, cantRegaloEntrega: true, cantPedido: true, cantRegaloPedido: true } },
          _count: { select: { ajustesCantidad: true, reduccionesComerciales: true } },
        },
      }),
      tx.historial.findMany({
        where: { entidad: 'Pedido', accion: 'UPDATE', registroId: { in: ids }, datos: { contains: 'ENTREGA' } },
        select: { id: true, registroId: true, datos: true, fecha: true },
        take: MAX_EVIDENCIAS + 1,
      }),
      ids.length ? tx.embarqueMovimiento.findMany({
        where: {
          tipo: { in: ['ENTREGA', 'PROMOCION'] },
          sustitucionEntrega: { none: {} },
          sustitucionRecepcion: { none: {} },
          retornos: { none: {} },
          AND: [
            { OR: [CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO].map(captura => ({ metadata: { path: ['captura'], equals: captura } })) },
            { OR: ids.map(id => ({ metadata: { path: ['pedidoId'], equals: id } })) },
          ],
        },
        select: { id: true, producto: true, tipo: true, cantidad: true, metadata: true },
        take: MAX_EVIDENCIAS + 1,
      }) : Promise.resolve([]),
      tx.historial.findMany({
        where: { entidad: 'Pedido', accion: 'CREATE', registroId: { in: ids }, datos: { contains: 'DECLARACION_FECHA_VENTA_LIBRE_630' } },
        select: { id: true, registroId: true, datos: true, fecha: true },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.retorno.findMany({
        where: { pedidoId: { in: ids } },
        select: { id: true, pedidoId: true, embarqueId: true, producto: true, cantidad: true, createdAt: true,
          movimiento: { select: movimientoCompensatorioSelect } },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.sustitucion.findMany({
        where: { pedidoId: { in: ids } },
        select: { id: true, pedidoId: true, embarqueId: true, createdAt: true,
          movimientoRecepcion: { select: movimientoCompensatorioSelect }, movimientoEntrega: { select: movimientoCompensatorioSelect } },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.pedidoReduccionComercial.findMany({
        where: { pedidoId: { in: ids } },
        select: { id: true, pedidoId: true, producto: true, cantidadReducida: true, estado: true,
          solicitadoAt: true, resueltoAt: true, notaCreditoId: true },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.pedidoCantidadAjuste.findMany({
        where: { pedidoId: { in: ids } },
        select: { id: true, pedidoId: true, producto: true, cantidadOriginal: true, cantidadNueva: true, delta: true, createdAt: true },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.pedidoCorreccionPrecio.findMany({
        where: { pedidoId: { in: ids } },
        select: { id: true, pedidoId: true, producto: true, estado: true, solicitadoAt: true, resueltoAt: true },
        take: MAX_EVIDENCIAS + 1,
      }),
      tx.historial.findMany({
        where: { entidad: 'Pedido', accion: 'UPDATE', registroId: { in: ids },
          OR: [{ datos: { contains: '"ANULAR"' } }, { datos: { contains: '"CANCELAR"' } }] },
        select: { id: true, registroId: true, datos: true, fecha: true },
        take: MAX_EVIDENCIAS + 1,
      }),
    ])
    if (auditorias.length > MAX_EVIDENCIAS || movimientos.length > MAX_EVIDENCIAS || declaraciones.length > MAX_EVIDENCIAS ||
        [retornos, sustituciones, reducciones, ajustes, precios, anulaciones].some(rows => rows.length > MAX_EVIDENCIAS))
      throw new Error('EVIDENCIA_PROYECCION_630_EXCEDE_LIMITE')
    const evidencia = adaptarEvidenciaCruda630(auditorias, movimientos)
    const compensaciones = adaptarCompensaciones630(retornos, sustituciones)
    const comerciales = anulaciones.flatMap(a => {
      try {
        const d = JSON.parse(a.datos)
        if (d?.modo !== 'ANULAR' && d?.modo !== 'CANCELAR') return []
        return [{ id: a.id, pedidoId: a.registroId, tipo: d.modo as 'ANULAR' | 'CANCELAR',
          fechaRegistro: a.fecha.toISOString(), efectoFisico: 'NO_ACREDITADO' as const }]
      } catch { return [] }
    })
    const encontrados = new Set(pedidos.map(p => p.id))
    return {
      modo: 'SOLO_LECTURA' as const,
      cobertura: 'IDS_EXPLICITOS_NO_CERTIFICAN_DIA' as const,
      consistencia: 'SNAPSHOT_REPEATABLE_READ' as const,
      alcance: 'ENTREGAS_Y_COMPENSACIONES_VINCULADAS_POR_PEDIDO' as const,
      pedidosNoEncontrados: ids.filter(id => !encontrados.has(id)),
      incidencias: evidencia.incidencias,
      indiciosLegado: evidencia.indiciosLegado,
      compensaciones,
      // También conservar evidencia huérfana si la fila actual ya no existe.
      evidenciaSinPedido: evidencia.lineas.filter(l => !encontrados.has(l.pedidoId)),
      declaracionesSinPedido: declaraciones.filter(d => !encontrados.has(d.registroId)).map(d => ({ id: d.id, pedidoId: d.registroId })),
      pedidos: pedidos.sort((a, b) => a.id.localeCompare(b.id)).map(p => {
        const fisicas = unidadesFisicasEntregadas(p)
        const acumulados = [fisicas.agua, fisicas.hielo, fisicas.botellon, fisicas.bolsaAgua, fisicas.bolsaHielo]
        const fuentes = evidencia.lineas.filter(l => l.pedidoId === p.id)
        const incidencias = evidencia.incidencias.filter(i => i.pedidoId === p.id)
        const cambios = compensaciones.cambios.filter(c => c.pedidoId === p.id)
        const devoluciones = compensaciones.devoluciones.filter(d => d.pedidoId === p.id)
        const compensacion = {
          cambios, devoluciones,
          incidencias: compensaciones.incidencias.filter(i => i.pedidoId === p.id),
          anulaciones: comerciales.filter(a => a.pedidoId === p.id),
          reducciones: reducciones.filter(a => a.pedidoId === p.id).sort((a, b) => a.id.localeCompare(b.id)),
          ajustes: ajustes.filter(a => a.pedidoId === p.id).sort((a, b) => a.id.localeCompare(b.id)),
          precios: precios.filter(a => a.pedidoId === p.id).sort((a, b) => a.id.localeCompare(b.id)),
          efectoNeto: 'NO_CERTIFICADO' as const,
        }
        const venta = adaptarVentaNacimiento630(p, declaraciones, fuentes.length > 0 || incidencias.length > 0 ||
          cambios.length > 0 || devoluciones.length > 0)
        const motivos = [
          ...venta.motivos,
          ...(cambios.length || devoluciones.length ? ['COMPENSACIONES_FISICAS_SIN_VINCULO_CAUSAL'] : []),
          ...(compensacion.anulaciones.length ? ['ANULACION_O_CANCELACION_HISTORICA_REVISAR'] : []),
          ...(['ANULADO', 'CANCELADO'].includes(p.estadoEntrega) ? ['ESTADO_TERMINAL_REVISAR_COMPENSACION'] : []),
          ...(p._count.ajustesCantidad || p._count.reduccionesComerciales ? ['AJUSTES_O_REDUCCIONES_REVISAR_COMPARABILIDAD'] : []),
          ...(incidencias.length ? ['EVIDENCIA_CON_INCIDENCIAS'] : []),
        ]
        return {
          pedidoId: p.id, estadoActual: p.estadoEntrega, motivos, fuentes, incidencias, ventaNacimiento: venta, compensacion,
          lineas: PRODUCTOS.flatMap((producto, i) => {
            const hechos = [...fuentes, ...venta.lineas].filter(l => l.producto === producto).map(l => l.hecho)
            // No convertir un acumulado corrupto en cero; informarlo aparte.
            if (!Number.isSafeInteger(acumulados[i]) || acumulados[i] < 0) return []
            if (!acumulados[i] && !hechos.length) return []
            return [proyectarLineaEntrega630({ pedidoId: p.id, producto, acumuladoActual: acumulados[i],
              acumuladoComparable: motivos.length === 0, hechos })]
          }),
          acumuladosInvalidos: PRODUCTOS.flatMap((producto, i) =>
            !Number.isSafeInteger(acumulados[i]) || acumulados[i] < 0 ? [{ producto, cantidad: acumulados[i] }] : []),
        }
      }),
    }
}
