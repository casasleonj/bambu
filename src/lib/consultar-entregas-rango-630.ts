/**
 * #630 F1-B2: descubrimiento acotado y reconstrucción en un único snapshot.
 * Los movimientos de custodia NO son otra suma de entregas a clientes.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { leerProyeccionEntregas630, MAX_EVIDENCIAS_630, MAX_PEDIDOS_RANGO_630 } from './consultar-proyeccion-entregas-630'
import { CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO } from './entrega-fisica-viva'
import { limitarHechosRango630, tokensCalendario630, validarRango630, type Rango630 } from './rango-entregas-630'

const limite = MAX_EVIDENCIAS_630 + 1
const movimientoRegistroSelect = {
  id: true, embarqueId: true, tipo: true, producto: true, cantidad: true, origen: true, destino: true, createdAt: true,
} satisfies Prisma.EmbarqueMovimientoSelect
const texto = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v : null
const objeto = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null

/** Se abre exactamente una transacción. No llamar al wrapper por IDs desde ella. */
export async function consultarEntregasRango630(db: Pick<PrismaClient, '$transaction'>, rango: Rango630) {
  const r = validarRango630(rango)
  return db.$transaction(tx => leerEntregasRango630(tx, r), { isolationLevel: 'RepeatableRead', timeout: 30_000 })
}

/** Composable exclusivamente en una transacción RepeatableRead. */
export async function leerEntregasRango630(tx: Prisma.TransactionClient, rango: Rango630) {
  const r = validarRango630(rango)
  const intervalo = { gte: r.desde, lt: r.hasta }
  const dias = tokensCalendario630(r)
  // Buscar también el día local completo cuando la hora efectiva no es conocida.
  const diaInicio = new Date(new Date(+r.desde - 18_000_000).toISOString().slice(0, 10) + 'T00:00:00-05:00')
  const diaFin = new Date(+new Date(new Date(+r.hasta - 1 - 18_000_000).toISOString().slice(0, 10) + 'T00:00:00-05:00') + 86_400_000)
  const diasLocales = { gte: diaInicio, lt: diaFin }
  const [pedidos, auditorias, movimientos, retornos, sustituciones, recoveries, ajustes, reducciones, precios] = await Promise.all([
    tx.pedido.findMany({
      where: { OR: [
        { fecha: diasLocales }, { entregadoAt: diasLocales }, { occurredAt: diasLocales },
        { capturedAt: diasLocales }, { serverReceivedAt: diasLocales },
      ] },
      select: { id: true }, take: MAX_PEDIDOS_RANGO_630 + 1,
    }),
    tx.historial.findMany({
      where: { entidad: 'Pedido',
        AND: [
          { OR: [
            { accion: 'UPDATE', OR: [{ datos: { contains: 'ENTREGA' } }, { datos: { contains: '"ANULAR"' } }, { datos: { contains: '"CANCELAR"' } }] },
            { accion: 'CREATE', datos: { contains: 'DECLARACION_FECHA_VENTA_LIBRE_630' } },
          ] },
          { OR: [{ fecha: diasLocales }, ...dias.map(d => ({ datos: { contains: d } }))] },
        ],
      },
      select: { id: true, registroId: true }, take: limite,
    }),
    tx.embarqueMovimiento.findMany({
      where: { createdAt: intervalo },
      select: { id: true, embarqueId: true, tipo: true, producto: true, cantidad: true,
        origen: true, destino: true, createdAt: true, metadata: true,
        retornos: { select: { id: true, pedidoId: true } },
        sustitucionRecepcion: { select: { id: true, pedidoId: true } },
        sustitucionEntrega: { select: { id: true, pedidoId: true } },
      }, take: limite,
    }),
    tx.retorno.findMany({
      where: { createdAt: intervalo }, select: { id: true, pedidoId: true, embarqueId: true, producto: true,
        cantidad: true, movimientoId: true, createdAt: true, movimiento: { select: movimientoRegistroSelect } }, take: limite,
    }),
    tx.sustitucion.findMany({
      where: { createdAt: intervalo }, select: { id: true, pedidoId: true, clienteId: true, embarqueId: true,
        movimientoRecepcionId: true, movimientoEntregaId: true, createdAt: true,
        movimientoRecepcion: { select: movimientoRegistroSelect }, movimientoEntrega: { select: movimientoRegistroSelect } }, take: limite,
    }),
    tx.recoveryDecision.findMany({
      where: { createdAt: intervalo }, select: { id: true, embarqueId: true, sourceEventId: true, pedidoOrigenId: true,
        pedidoDestinoId: true, producto: true, tipo: true, cantidad: true, cantidadAplicada: true, resultado: true, createdAt: true, sourceEvent: { select: movimientoRegistroSelect } }, take: limite,
    }),
    tx.pedidoCantidadAjuste.findMany({ where: { createdAt: intervalo }, select: { pedidoId: true }, take: limite }),
    tx.pedidoReduccionComercial.findMany({ where: { resueltoAt: intervalo }, select: { pedidoId: true }, take: limite }),
    tx.pedidoCorreccionPrecio.findMany({ where: { resueltoAt: intervalo }, select: { pedidoId: true }, take: limite }),
  ])
  if ([auditorias, movimientos, retornos, sustituciones, recoveries, ajustes, reducciones, precios].some(x => x.length >= limite))
    throw new Error('EVIDENCIA_RANGO_630_EXCEDE_LIMITE')
  const motivos = new Map<string, Set<string>>()
  function candidato(id: string | null, motivo: string) {
    if (!id) return
    const set = motivos.get(id) ?? new Set<string>()
    set.add(motivo); motivos.set(id, set)
    if (motivos.size > MAX_PEDIDOS_RANGO_630) throw new Error('PEDIDOS_RANGO_630_EXCEDE_LIMITE')
  }
  pedidos.forEach(p => candidato(p.id, 'FECHA_REGISTRADA_EN_PEDIDO'))
  auditorias.forEach(a => candidato(a.registroId, 'AUDITORIA_CANDIDATA_NO_CERTIFICADA_POR_TEXTO'))
  retornos.forEach(a => candidato(a.pedidoId, 'RETORNO_REGISTRADO'))
  sustituciones.forEach(a => candidato(a.pedidoId, 'SUSTITUCION_REGISTRADA'))
  recoveries.forEach(a => {
    candidato(a.pedidoOrigenId, 'RECOVERY_ORIGEN_REGISTRADO')
    candidato(a.pedidoDestinoId, 'RECOVERY_DESTINO_REGISTRADO')
  })
  ajustes.forEach(a => candidato(a.pedidoId, 'AJUSTE_REGISTRADO'))
  reducciones.forEach(a => candidato(a.pedidoId, 'REDUCCION_RESUELTA'))
  precios.forEach(a => candidato(a.pedidoId, 'PRECIO_RESUELTO'))
  for (const m of movimientos) {
    const meta = objeto(m.metadata)
    if (meta && [CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO].includes(String(meta.captura))) {
      candidato(texto(meta.pedidoId), 'MOVIMIENTO_CAPTURADO')
    }
    for (const ref of [...m.retornos, ...m.sustitucionRecepcion, ...m.sustitucionEntrega])
      candidato(ref.pedidoId, 'RELACION_MOVIMIENTO_COMPENSATORIO')
  }

  const proyeccion = await leerProyeccionEntregas630(tx, [...motivos.keys()])
  const movimientosAtribuidos = new Set(proyeccion.pedidos.flatMap(p => p.fuentes.flatMap(f => f.movimientos)))
  const encontrados = new Set(proyeccion.pedidos.map(p => p.pedidoId))
  // No sumar esta vista a la proyección: contiene los movimientos ya conciliados
  // y los no conciliados, incluyendo los agregados de cierre y los de custodia.
  const custodia = movimientos.sort((a, b) => a.id.localeCompare(b.id)).map(m => {
    const meta = objeto(m.metadata)
    const refs = [...m.retornos, ...m.sustitucionRecepcion, ...m.sustitucionEntrega]
    const ids = [...new Set(refs.map(x => x.pedidoId).filter((x): x is string => !!x))]
    const captura = meta && [CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO].includes(String(meta.captura))
      ? texto(meta.pedidoId) : null
    if (captura && !ids.includes(captura)) ids.push(captura)
    ids.sort()
    return { id: m.id, embarqueId: m.embarqueId, tipo: m.tipo, producto: m.producto, cantidad: m.cantidad,
      origen: m.origen, destino: m.destino, fechaRegistro: m.createdAt.toISOString(), pedidosCandidatos: ids,
      referencias: refs.map(x => x.id).sort(),
      atribucion: movimientosAtribuidos.has(m.id) ? 'YA_EN_PROYECCION' as const :
        ids.length === 0 ? 'SIN_PEDIDO_ATRIBUIBLE' as const :
        ids.length > 1 || ids.some(id => !encontrados.has(id)) ? 'VINCULO_EN_REVISION' as const : 'VINCULO_NO_ES_ENTREGA_CERTIFICADA' as const,
      efectoEnEntregasRango: 'NO_SUMAR' as const }
  })
  return {
    ...proyeccion,
    cobertura: 'RANGO_CANDIDATOS_ACOTADO_NO_CERTIFICADO' as const,
    rango: { desde: r.desde.toISOString(), hasta: r.hasta.toISOString(), extremoHasta: 'EXCLUSIVO' as const },
    limitaciones: [
      'NO_CUBRE_PEDIDOS_SIN_NINGUN_INDICIO_TEMPORAL_EN_RANGO',
      'FECHA_REGISTRO_CUSTODIA_NO_ES_FECHA_EFECTIVA',
      'RESIDUALES_Y_CONFLICTOS_GLOBALES_NO_ATRIBUIBLES_AL_RANGO',
      'IDENTIDAD_GLOBAL_EVENTOS_FUERA_DE_CANDIDATOS_NO_CERTIFICADA',
    ] as const,
    candidatos: [...motivos].sort(([a], [b]) => a.localeCompare(b)).map(([pedidoId, ms]) => ({ pedidoId, motivos: [...ms].sort() })),
    custodia,
    retornosRegistrados: retornos.sort((a, b) => a.id.localeCompare(b.id)),
    sustitucionesRegistradas: sustituciones.sort((a, b) => a.id.localeCompare(b.id)),
    recoveryRegistrados: recoveries.sort((a, b) => a.id.localeCompare(b.id))
      .map(a => ({ ...a, efectoEnEntregasRango: 'NO_SUMAR' as const })),
    pedidos: proyeccion.pedidos.map(p => ({
      ...p, motivosDescubrimiento: [...(motivos.get(p.pedidoId) ?? [])].sort(),
      lineas: p.lineas.map(l => ({ ...l, enRango: limitarHechosRango630(l.detalle, r),
        residualGlobalNoImputado: l.residualSinFecha })),
    })),
  }
}
