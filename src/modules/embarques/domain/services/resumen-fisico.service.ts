import { ReservaParcialError } from './reserva-parcial.service'
/** #1347/#1366: lectura compartida para lista y detalle. No autoriza cargas,
 * ventas ni compromisos. Los lectores de escritura conservan sus guardas. */
import type { Prisma, PrismaClient } from '@prisma/client'
import { emptyStock, type StockSnapshot } from '@/lib/embarque-capacidad'
import { CAPTURA_ENTREGA_PEDIDO, leerMetadata } from '@/lib/entrega-fisica-viva'
import { seleccionarFuenteCarga, leerConciliacionesCarga, proyectarCarga } from '@/lib/conciliacion-carga'
import { leerEntregasLegadasMisiones } from '@/lib/entregado-misiones-anteriores'
import { leerEntregasRegalosDeMisiones } from '@/lib/entregas-consulta'
import { modoDisponibilidad, proyectarDisponibilidadFisica, proyectarPedidoLegacyFisico, PRODUCTOS_DISPONIBILIDAD, TIPOS_SALIDA, type DisponibilidadFisica } from './disponibilidad-fisica.service'
import { SalidasMisionService } from './salidas-mision.service'
import { leerCapturasComercialesMision, leerResumenComercialMisiones, type ResumenComercialEmbarque } from './leer-resumen-comercial-mision.service'
import { acumuladoConOrigenVerificable, resolverOrigenEntrega, leerEntregasAtribuidasEnLote, type EntregasAtribuidasMision } from './resumen-entregas-mision.service'

export type MotivoNoVerificacionFisica = 'CARGA_SIN_REGISTRO' | 'CARGA_INCONSISTENTE' | 'PEDIDO_SIN_DETALLE' | 'RETORNO_PENDIENTE' | 'ENTREGA_SIN_EVIDENCIA' | 'CUSTODIA_INCONSISTENTE' | 'RESERVA_PARCIAL_OBSOLETA'

export interface ResumenFisicoEmbarque {
  embarqueId: string
  estado: string
  /** Espejo informado, útil para un histórico sin ledger; no prueba custodia. */
  cargaDeclarada: StockSnapshot
  /** Carga acumulada conciliada, incluye recargas y ediciones válidas. */
  cargadas: StockSnapshot | null
  /** Recargas identificadas documentalmente, no se suman otra vez a la carga neta. */
  recargas: StockSnapshot | null
  comprometidas: StockSnapshot | null
  /** Compromiso actual + entregas de pedidos en este viaje (no asignación inicial histórica). */
  asignadasPedidos: StockSnapshot | null
  entregadasPedidos: StockSnapshot | null
  entregadasVentaLibre: StockSnapshot | null
  custodia: StockSnapshot | null
  /** Libre no negativo. Un déficit se informa por separado. Terminal: null. */
  disponibles: StockSnapshot | null
  deficit: StockSnapshot | null
  /** Diagnóstico del lector físico: incluye otras salidas y ajustes firmados.
   * No llamar entregadas ni volver a restar de cargadas (que ya incluye ediciones). */
  salidas: DisponibilidadFisica['salidas'] | null
  devueltasRegistradas: StockSnapshot
  verificacion: 'VERIFICADA' | 'NO_VERIFICADA' | 'TERMINAL'
  /** Motivos verificables de la lectura, nunca instrucciones de recarga. */
  motivosNoVerificacion?: MotivoNoVerificacionFisica[]
  /** Solo para los roles autorizados para ver dinero. */
  comercial?: ResumenComercialEmbarque
}

export function resumirDisponibilidad(
  embarqueId: string, estado: string, fisica: DisponibilidadFisica | null,
  cargaDeclarada: StockSnapshot, cargadas: StockSnapshot | null,
  recargas: StockSnapshot | null, devueltasRegistradas: StockSnapshot,
  comprometidas?: StockSnapshot,
  entregas?: EntregasAtribuidasMision,
  motivos: MotivoNoVerificacionFisica[] = [],
): ResumenFisicoEmbarque {
  const terminal = estado === 'CERRADO' || estado === 'CANCELADO'
  const verificable = cargadas !== null && fisica !== null && PRODUCTOS_DISPONIBILIDAD.every(p => fisica.custodia[p] >= 0)
  const disponibles = verificable && !terminal ? emptyStock() : null
  const deficit = verificable && !terminal ? emptyStock() : null
  if (disponibles && deficit && fisica) for (const p of PRODUCTOS_DISPONIBILIDAD) {
    disponibles[p] = Math.max(0, fisica.disponible[p])
    deficit[p] = Math.max(0, -fisica.disponible[p])
  }
  const pendientes = terminal ? null : (fisica?.comprometido ?? comprometidas ?? null)
  const entregadasPedidos = estado !== 'CANCELADO' ? entregas?.entregadasPedidos ?? null : null
  const entregadasVentaLibre = estado !== 'CANCELADO' ? entregas?.entregadasVentaLibre ?? null : null
  const asignadasPedidos = pendientes && entregadasPedidos ? emptyStock() : null
  if (asignadasPedidos && pendientes && entregadasPedidos) for (const p of PRODUCTOS_DISPONIBILIDAD) asignadasPedidos[p] = pendientes[p] + entregadasPedidos[p]
  return {
    embarqueId, estado, cargaDeclarada, cargadas, recargas,
    comprometidas: pendientes, asignadasPedidos, entregadasPedidos, entregadasVentaLibre,
    custodia: verificable && !terminal ? fisica.custodia : null,
    disponibles, deficit, salidas: verificable && estado !== 'CANCELADO' ? fisica.salidas : null,
    devueltasRegistradas,
    verificacion: terminal ? 'TERMINAL' : verificable ? 'VERIFICADA' : 'NO_VERIFICADA',
    ...(!terminal && !verificable ? { motivosNoVerificacion: [...new Set([...motivos, ...(fisica && PRODUCTOS_DISPONIBILIDAD.some(p=>fisica.custodia[p]<0) ? ['CUSTODIA_INCONSISTENTE' as const] : [])])] } : {}),
  }
}

function agrupar<T>(filas: readonly T[], id: (fila: T) => string | null): Map<string, T[]> {
  const resultado = new Map<string, T[]>()
  for (const fila of filas) {
    const key = id(fila)
    if (key === null) continue
    const items = resultado.get(key)
    if (items) items.push(fila)
    else resultado.set(key, [fila])
  }
  return resultado
}

/** Pasar un cliente transaccional de una lectura RepeatableRead (cuando se
 * muestran cifras de varias tablas). Los IDs ya deben estar autorizados por
 * el caller. Las consultas no crecen por pedido ni por embarque individual.
 * Los lotes acotados también limitan el filtro de evidencia JSON legada. */
export async function leerResumenFisicoEmbarques(db: Prisma.TransactionClient, ids: readonly string[], incluirImportes = false): Promise<Map<string, ResumenFisicoEmbarque>> {
  const resultado = new Map<string, ResumenFisicoEmbarque>()
  const unicos = [...new Set(ids)]
  for (let inicio = 0; inicio < unicos.length; inicio += 100) {
    const lote = unicos.slice(inicio, inicio + 100)
    const [embarques, movimientosRaw, pedidosRaw, conciliaciones, capturasComerciales] = await Promise.all([
      db.embarque.findMany({ where: { id: { in: lote } }, select: { ...seleccionarFuenteCarga, createdAt: true } }),
      db.embarqueMovimiento.findMany({ where: { embarqueId: { in: lote }, tipo: { in: [...TIPOS_SALIDA, 'AJUSTE_AUTORIZADO', 'RETORNO', 'RECARGA'] } },
        select: { embarqueId: true, tipo: true, producto: true, cantidad: true, origen: true, metadata: true, cargaId: true, sustitucionEntrega: { select: { id: true }, take: 1 } } }),
      // Sin take:50 del listado: la disponibilidad comprende todos los pedidos y regalos.
      db.pedido.findMany({ where: { embarqueId: { in: lote } }, include: { items: true, factura: { select: { id: true } } } }),
      leerConciliacionesCarga(db, lote),
      incluirImportes ? leerCapturasComercialesMision(db,lote) : null,
    ])
    const movimientosPorMision = agrupar(movimientosRaw, m => m.embarqueId)
    const pedidosPorMision = agrupar(pedidosRaw, p => p.embarqueId)
    const conciliacionesPorMision = agrupar(conciliaciones, c => c.registroId)
    const atribuidos = (ms: typeof movimientosRaw) => ms.filter(m => (m.tipo === 'ENTREGA' || m.tipo === 'PROMOCION') && leerMetadata(m.metadata).captura === CAPTURA_ENTREGA_PEDIDO).length
    const legadas = embarques.filter(e => e.estado !== 'CANCELADO' && modoDisponibilidad(e, atribuidos(movimientosPorMision.get(e.id) ?? [])) === 'ANTERIOR')
      .map(e => ({ embarqueId: e.id, creadaAt:e.createdAt, pedidos: (pedidosPorMision.get(e.id) ?? [])
        .filter(p => p.estadoEntrega !== 'CANCELADO' && p.estadoEntrega !== 'ANULADO').map(proyectarPedidoLegacyFisico) }))
    const [regalos, entregasAtribuidas] = await Promise.all([
      leerEntregasRegalosDeMisiones(db, legadas.map(m => m.embarqueId)),
      leerEntregasAtribuidasEnLote(db, embarques.filter(e=>e.estado!=='CANCELADO').map(e=>e.id), pedidosRaw, movimientosRaw, capturasComerciales?.pedidosPagados, new Map(embarques.map(e=>[e.id,e.createdAt]))),
    ])
    const evidencia = await leerEntregasLegadasMisiones(db, legadas.map(m => ({ embarqueId: m.embarqueId, creadaAt:m.creadaAt,
      pedidos: m.pedidos.filter(p => !p.items.some(i => i.cantRegaloPedido > 0)),
      idsEnEmbarque: m.pedidos.map(p => p.id) })), true,async()=>entregasAtribuidas.hechosPorPedido)
    const comerciales = capturasComerciales ? await leerResumenComercialMisiones(db,capturasComerciales.embarques,pedidosPorMision,entregasAtribuidas,capturasComerciales) : null
    const regalosPorMision = agrupar(regalos, r => r.embarqueId ?? null)
    const legadasPorMision = new Map(legadas.map(m => [m.embarqueId, m.pedidos]))
    const servicio = new SalidasMisionService()
    for (const e of embarques) {
      const ms = movimientosPorMision.get(e.id) ?? []
      const pedidos = pedidosPorMision.get(e.id) ?? []
      const proyecciones = PRODUCTOS_DISPONIBILIDAD.map(p => ({ producto: p, datos: proyectarCarga(e, p, conciliacionesPorMision.get(e.id) ?? []) }))
      const declarado = emptyStock(), carga = emptyStock(), devueltas = emptyStock(), recargas = emptyStock()
      const motivos: MotivoNoVerificacionFisica[] = []
      let cargaVerificada = e.cargas.length > 0
      if (!cargaVerificada) motivos.push('CARGA_SIN_REGISTRO')
      const recargaIds = new Set(ms.flatMap(m => m.tipo === 'RECARGA' && m.cargaId ? [m.cargaId] : []))
      const recargasVerificadas = ms.filter(m => m.tipo === 'RECARGA').every(m => m.cargaId && e.cargas.some(c => c.id === m.cargaId)) &&
        e.cargas.filter(c => !recargaIds.has(c.id)).length <= 1
      for (const { producto, datos } of proyecciones) {
        declarado[producto] = datos.espejo
        carga[producto] = datos.historial
        devueltas[producto] = e.productos.find(p => p.producto === producto)?.devueltas ?? 0
        recargas[producto] = datos.cargas.filter(c => recargaIds.has(c.cargaId)).reduce((s,c) => s+c.cantidad,0)
        if (datos.discrepancia || datos.invalida || datos.historial < 0) { cargaVerificada = false; motivos.push('CARGA_INCONSISTENTE') }
      }
      // Convertir los registros de carga en la entrada original del lector:
      // las ediciones de carga ya se contabilizan en los movimientos, NO aquí.
      const cargas = proyecciones.flatMap(({producto, datos}) => datos.cargas.map(c => ({ producto, cantidad: c.cantidad })))
      const movimientos = ms.filter(m => m.tipo !== 'RECARGA')
      let legadoAtribuido: StockSnapshot | null = null
      // Un pedido con cantidades legacy pero sin PedidoItem no puede aportar
      // una certeza sobre la custodia o el compromiso (regla de lectura, no de escritura).
      const pedidosVerificados = pedidos.every(p => ['CANCELADO','ANULADO'].includes(p.estadoEntrega) || p.items.length > 0)
      // En una misión no terminal un retorno físico a inspección puede requerir
      // conciliación; el retorno de envase vacío identificado #353 no es mercancía libre.
      const retornoPendiente = e.estado !== 'CERRADO' && ms.some(m => m.tipo === 'RETORNO' && m.origen === 'VEHICULO' &&
        !(m.producto === 'BOTELLON' && leerMetadata(m.metadata).tipoEnvase === 'RECOGIDO'))
      let salidaVerificada = pedidosVerificados && !retornoPendiente
      if (!pedidosVerificados) motivos.push('PEDIDO_SIN_DETALLE')
      if (retornoPendiente) motivos.push('RETORNO_PENDIENTE')
      const previa = evidencia.get(e.id)
      if (previa) {
        if(previa.ambiguos.size){salidaVerificada=false;motivos.push('ENTREGA_SIN_EVIDENCIA')}
        try {
          const pedidosLegados = legadasPorMision.get(e.id) ?? []
          const declarados = regalosPorMision.get(e.id) ?? []
          const hechosRegalo = declarados.filter(h => {
            const p=entregasAtribuidas.pedidos.get(h.pedidoId)
            return p && resolverOrigenEntrega(h,p,entregasAtribuidas.nacidasEntregadas)===e.id
          })
          // Una captura contradictoria no se omite como si fuera externa.
          if (declarados.some(h=>{
            if (h.embarqueSalidaId === null) return false // retiro explícito: no salida física, incluso si el pedido fue liberado
            const p=entregasAtribuidas.pedidos.get(h.pedidoId)
            return !p || resolverOrigenEntrega(h,p,entregasAtribuidas.nacidasEntregadas)===undefined
          })) { salidaVerificada=false; motivos.push('ENTREGA_SIN_EVIDENCIA') }
          legadoAtribuido = servicio.proyectarEntregadasLegadas(pedidosLegados, [], [], previa.previas, previa.soltados, hechosRegalo)
          // #1375: todo el acumulado de un pedido con regalo debe tener
          // evidencia ajena (incluida la anterior a crear la misión) o propia
          // YA contada por este lector. Un hecho propio aislado no permite
          // suponer que otras entregas sin origen se quedaron a bordo.
          const idsRegalo = new Set([
            ...pedidosLegados.filter(p=>p.items.some(i=>i.cantRegaloPedido>0) &&
              p.items.some(i=>i.cantEntrega>0 || i.cantRegaloEntrega>0)).map(p=>p.id),
            ...hechosRegalo.map(h=>h.pedidoId), // también los pedidos ya soltados
            ...[...(entregasAtribuidas.candidatos.get(e.id)??[])].filter(id=>{
              const p=entregasAtribuidas.pedidos.get(id)
              return !!p && p.embarqueId!==e.id && p.items.some(i=>(i.cantRegaloPedido??0)>0) &&
                p.items.some(i=>i.cantEntrega>0 || i.cantRegaloEntrega>0)
            }),
          ])
          const hechosContados = new Set(hechosRegalo.map(h=>h.id))
          if ([...idsRegalo].some(id=>{
            const p=entregasAtribuidas.pedidos.get(id)
            return !p || (p.embarqueId!==e.id && !hechosRegalo.some(h=>h.pedidoId===id)) || !acumuladoConOrigenVerificable(p,entregasAtribuidas.hechosPorPedido.get(id)??[],e.id,e.createdAt,entregasAtribuidas.nacidasEntregadas,hechosContados)
          })) { salidaVerificada=false; motivos.push('ENTREGA_SIN_EVIDENCIA') }
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith('REGALO_MISION_SIN_EVIDENCIA:')) throw error
          salidaVerificada = false; motivos.push('ENTREGA_SIN_EVIDENCIA')
        }
      }
      let fisica:DisponibilidadFisica|null=null
      try { fisica = proyectarDisponibilidadFisica({ embarque: e, cargas, movimientos, atribuidos: atribuidos(ms), pedidos, legadoAtribuido }) }
      catch(error){
        if(!(error instanceof ReservaParcialError))throw error
        // No dejar caer la lista completa ni convertir incertidumbre en carga libre.
        salidaVerificada=false;motivos.push('RESERVA_PARCIAL_OBSOLETA')
      }
      const resumen = resumirDisponibilidad(e.id, e.estado, salidaVerificada ? fisica : null, declarado,
        cargaVerificada ? carga : null, cargaVerificada && recargasVerificadas ? recargas : null, devueltas, pedidosVerificados ? fisica?.comprometido : undefined, entregasAtribuidas.resumenes.get(e.id), motivos)
      const comercial=comerciales?.get(e.id)
      resultado.set(e.id, comercial ? {...resumen,comercial} : resumen)
    }
  }
  return resultado
}

/** #1347: una sola foto de lectura para la fila y su resumen físico.
 * El caller conserva sus filtros y permisos; no se acepta una lista de IDs
 * del cliente. Las demás lecturas legacy no necesitan esta transacción. */
export async function leerConResumenFisico<T>(
  db: Pick<PrismaClient, '$transaction'>,
  leer: (tx: Prisma.TransactionClient) => Promise<T>,
  idsDe: (value: T) => readonly string[],
  incluirImportes = false,
): Promise<{ value: T; resumenes: Map<string, ResumenFisicoEmbarque> }> {
  return db.$transaction(async tx => {
    const value = await leer(tx)
    const resumenes = await leerResumenFisicoEmbarques(tx, idsDe(value), incluirImportes)
    return { value, resumenes }
  }, { isolationLevel: 'RepeatableRead' })
}

/** #1347: opciones históricas del mismo alcance/fecha, no del padrón activo.
 * El filtro del repartidor se aplica después de derivarlas. */
export function leerRepartidoresRango(db: Pick<Prisma.TransactionClient, 'trabajador'>, where: Prisma.EmbarqueWhereInput) {
  return db.trabajador.findMany({
    where: { embarques: { some: where } },
    select: { id: true, nombre: true },
    orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
  })
}
