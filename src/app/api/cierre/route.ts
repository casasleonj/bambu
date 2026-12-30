import { publishRealtimeEvent } from '@/lib/realtime'
import { mensajeProduccionSinVerificar } from '@/lib/foto-bodega'
import { InventarioCambioError, InventarioSinEvidenciaError, JustificacionInventarioError, resolverInventarioAGuardar } from '@/lib/inventario-cierre-guardar'
import { abrirCasosInventario } from '@/lib/casos-inventario'
import { leerNovedadesGastosCierre } from '@/lib/gastos-correcciones'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { puedeConfirmarPagos, listarConfirmadoresDePagos } from '@/lib/confirmador-pagos'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { CierreCreateSchema } from '@/lib/validators'
import { EstadoEmbarque, EstadoEntrega, Prisma } from '@prisma/client'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { getTodayString } from '@/lib/dates'
import { startOfDayInBogota, nowInBogota } from '@/lib/date-helpers'
import { notifyEvent } from '@/lib/notifications/notify-event'
import { NotificationEventType } from '@/lib/notifications/event-types'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { marcarVersionProduccionCierre } from '@/lib/produccion-cierre-version'
import { whereEmbarquesPendientesCierreDia } from '@/lib/cierre-dia-embarques'
import { CobrosSinConciliarError } from '@/lib/cobro-cartera'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { resumirFiadoDeDiaPasado } from '@/lib/fiado-al-corte-dia'
import { calcularNetoCierre, calcularEfectivoEsperado } from '@/lib/cierre-totales'
import { leerArqueoDeclarado } from '@/lib/cierre-arqueo'
import { diasObligatoriosAntesDe, type DiaHueco } from '@/lib/cierre-huecos'
import { exigirBaseVigente, BaseFaltanteError, BaseCambioError } from '@/lib/base-caja-dia'
// #740: el inicial del día se recalcula en el cierre y se contrasta con el que declara la pantalla.
import { resolverStockInicial } from '@/lib/stock-inicial'
import { exigirStockInicialVigente, StockInicialCambioError } from '@/lib/stock-inicial-contrato'
import { exigirProduccionReportada, exigirConteoFinalReportado, ProduccionFaltanteError, ConteoFinalFaltanteError } from '@/lib/cierre-produccion-requerida'
import { leerPagosComisionCaja, leerCorreccionesPosterioresAlCierre } from '@/lib/comision-pagada'
import { gastosDeReporte, gastosSinReferencia, gastosConReferencia, idsGastosReporte, leerObservacionesComisionCaja, leerObservacionesNominaCaja, normalizarObservacion, puedeLeerObservaciones } from '@/lib/observacion-pago'
import { leerGastosRetroactivosCierre } from '@/lib/cierre-gastos-retroactivos'
// #1222: cobros registrados hoy después del cierre (también sobre pedidos anteriores al cierre).
import { leerCobrosPostCierre } from '@/lib/cobros-post-cierre'
import { validarConteosReporte, faltaObjetoConteos, CODIGO_PANTALLA_DESACTUALIZADA, MENSAJE_PANTALLA_DESACTUALIZADA, construirReporteJefes, cierreGuardadoDesdeFila, type DatosReporteJefesGuardados } from '@/lib/reporte-jefes'

/** #306: hay días anteriores sin cerrar que tuvieron operación (o son demasiados para revisarlos). */
class HuecoConOperacionError extends Error {
  constructor(readonly dias: DiaHueco[]) {
    super('CIERRE_HUECO')
  }
}

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // #1183: el detalle financiero del corte no se expone a repartidores ni
  // producción. Los roles coinciden con el PDF y no se cambian permisos de UI.
  const rol = (authResult.user as { role?: string } | undefined)?.role
  if (rol !== 'ADMIN' && rol !== 'ASISTENTE' && rol !== 'CONTADOR') return apiError('No tiene permisos para consultar el cierre.', 403)
  // #1264: la observación general (y las referencias/notas de pago) solo se sirven a ADMIN/CONTADOR.
  const leeNotas = puedeLeerObservaciones((authResult.user as { role?: string } | undefined)?.role)
  try {
    const fechaParam = request.nextUrl.searchParams.get('fecha')
    const fechaStr = fechaParam || getTodayString()
    const startOfDay = startOfDayInBogota(fechaStr)
    const endOfDay = new Date(startOfDay.getTime() + 86_400_000)

    // 1. Check for existing cierre FIRST
    const cierreExistente = await prisma.cierreDia.findUnique({
      where: { fecha: startOfDay },
    })

    if (cierreExistente?.reporte) {
      const reporteGuardado =
        typeof cierreExistente.reporte === 'string'
          ? JSON.parse(cierreExistente.reporte)
          : cierreExistente.reporte

      // Apply defaults for v1.0 snapshots that may be missing new fields
      const reporte = {
        cobroVentasHoy: 0,
        cobroCartera: 0,
        porConfirmar: { total: 0, count: 0, porMetodo: {}, diasPreviosCount: 0, diasPreviosTotal: 0 },
        totalNotasCredito: 0,
        ventasPorOrigen: [],
        facturasEmitidas: 0,
        facturasPagadasCount: 0,
        facturasPagadasTotal: 0,
        facturasPorCobrarCount: 0,
        facturasPorCobrarTotal: 0,
        facturasParcialCount: 0,
        facturasParcialTotal: 0,
        facturasAnuladasCount: 0,
        facturas: [],
        totalGastos: 0,
        gastosPorCategoria: [],
        embarques: [],
        pedidosCanceladosCount: 0,
        pedidosCanceladosTotal: 0,
        pedidosNoEntregadosCount: 0,
        pedidosNoEntregadosTotal: 0,
        pedidosAnuladosCount: 0,
        pedidosAnuladosTotal: 0,
        clientesNuevos: 0,
        descuentosRepartidorTotal: 0,
        descuentosRepartidorCount: 0,
        descuentos: [],
        trabajadores: [],
        arqueo: null,
        totalContado: null,
        diferenciaArqueo: null,
        _version: '1.0',
        ...reporteGuardado,
      }

      // Las novedades posteriores son lecturas, nunca modifican el cierre guardado.
      // Para cierres antiguos sin horaCierre se usa el timestamp de creación.
      let postCierre = null
      if (cierreExistente.horaCierre || cierreExistente.createdAt) {
        const hc = cierreExistente.horaCierre ?? cierreExistente.createdAt
        const [pedidosPost, embarquesPost, gastosPost, gastosRetroactivos, cobros] = await Promise.all([
          prisma.pedido.findMany({
            where: {
              fecha: { gte: hc, lt: endOfDay },
              estadoEntrega: { notIn: [EstadoEntrega.CANCELADO, EstadoEntrega.ANULADO] },
            },
            include: { pagos: true, cliente: { select: { nombre: true } } },
          }),
          prisma.embarque.findMany({
            where: {
              fecha: { gte: hc, lt: endOfDay },
              estado: { not: EstadoEmbarque.CANCELADO },
            },
            include: {
              trabajador: { select: { nombre: true } },
              ruta: { select: { nombre: true } },
            },
          }),
          prisma.gasto.findMany({
            where: { fecha: { gte: hc, lt: endOfDay } },
          }),
          leerGastosRetroactivosCierre(prisma, { inicio: startOfDay, fin: endOfDay, horaCierre: hc }),
          leerCobrosPostCierre(prisma, { horaCierre: hc, finDia: endOfDay }),
        ])
        postCierre = {
          pedidos: pedidosPost.map(p => ({
            id: p.id,
            numero: p.numero,
            cliente: p.cliente?.nombre,
            total: Number(p.total),
            totalPagado: Number(p.totalPagado),
            saldo: Number(p.saldo),
            estadoEntrega: p.estadoEntrega,
            origen: p.origen,
            pagos: p.pagos.map(pg => ({ metodo: pg.metodo, monto: Number(pg.monto) })),
          })),
          embarques: embarquesPost.map(e => ({
            numero: e.numero,
            repartidor: e.trabajador?.nombre,
            ruta: e.ruta?.nombre,
            pacasAgua: e.pacasAgua,
            pacasHielo: e.pacasHielo,
            estado: e.estado,
          })),
          gastos: gastosPost.map(g => ({
            categoria: g.categoria,
            descripcion: g.descripcion,
            monto: Number(g.monto),
          })),
          // Se informa aparte: NO forma parte del neto de ventas nocturnas.
          gastosRetroactivos,
          // #1222: cada cobro posterior al cierre una sola vez (misma regla de la caja). No suma a ningún cierre.
          cobros,
        }
      }

      const lectorAjustes = authResult.user.id && ['ADMIN', 'CONTADOR'].includes(authResult.user.role ?? '')
        ? await prisma.user.findUnique({ where: { id: authResult.user.id }, select: { rol: true, activo: true } }) : null
      const correccionesGastos = lectorAjustes?.activo && ['ADMIN', 'CONTADOR'].includes(lectorAjustes.rol)
        ? await leerNovedadesGastosCierre(prisma, startOfDay, endOfDay, cierreExistente.horaCierre ?? cierreExistente.createdAt) : undefined
      // Lectura adicional identificada: nunca reemplaza columnas ni JSON del cierre consolidado.
      const pagosComisionActuales = await leerPagosComisionCaja(prisma, startOfDay, endOfDay)
      const notasComisionCaja = leeNotas ? await leerObservacionesComisionCaja(prisma, pagosComisionActuales.pagos) : undefined
      const comisionGuardada = Number(cierreExistente.comisiones)
      const conciliacionComisiones = {
        original: comisionGuardada, actual: pagosComisionActuales.efectivo,
        diferencia: Math.round((pagosComisionActuales.efectivo - comisionGuardada) * 100) / 100,
        pagosCaja: pagosComisionActuales.pagos, sinFechaVerificada: pagosComisionActuales.sinFechaVerificada,
        // #834: correcciones de día real hechas después de este cierre; explican la diferencia y no se suman a nada.
        correccionesPosteriores: await leerCorreccionesPosterioresAlCierre(prisma, { fecha: startOfDay, createdAt: cierreExistente.createdAt }),
      }
      // #796 fase 2: la cifra guardada no se recalcula ni se reescribe; solo se informa lo que sigue pendiente hoy.
      const fiadoAlCorte = await resumirFiadoDeDiaPasado(prisma, fechaStr, { guardado: true })
      // #1264: tras cerrar, la nota del sueldo pagado en caja se consulta también en Cierre → Gastos. El snapshot
      // guarda `gastosDelDia` sin `nominaId` y no persiste la nota; se reconstruye solo en esta RESPUESTA (lectura),
      // por id de gasto y solo para ADMIN/CONTADOR, sin tocar el JSON guardado, PDF, Reporte Jefes ni importes.
      const gastosGuardados = gastosDeReporte(reporteGuardado)
      // Solo las filas con `id` string sirven para el lookup; la lista de la respuesta siempre es la original completa.
      const notasNominaCerrado = leeNotas && gastosGuardados
        ? await leerObservacionesNominaCaja(prisma, idsGastosReporte(gastosGuardados))
        : null
      return apiSuccess({
        status: 'CERRADO',
        embarquesPendientes: [],
        cierre: {
          ...reporte,
          // #1264: solo si el snapshot traía la lista de gastos; los cierres históricos sin ella conservan su forma.
          // Se enriquece la lista ORIGINAL (mismas filas, sin borrar legado sin id) solo para ADMIN/CONTADOR.
          ...(leeNotas && notasNominaCerrado && gastosGuardados
            ? { gastosDelDia: gastosConReferencia(gastosGuardados, notasNominaCerrado.porGasto), observacionesNomina: notasNominaCerrado.observaciones }
            : {}),
          ...(fiadoAlCorte ? { fiadoAlCorte } : {}),
          numPedidos: cierreExistente.numPedidos,
          totalVentas: Number(cierreExistente.totalVentas),
          cobrado: Number(cierreExistente.cobrado), fiado: Number(cierreExistente.fiado),
          efectivo: Number(cierreExistente.efectivo), transferencia: Number(cierreExistente.transferencia),
          nequi: Number(cierreExistente.nequi), daviplata: Number(cierreExistente.daviplata), bono: Number(cierreExistente.bono),
          totalGastos: Number(cierreExistente.gastos), baseDia: Number(cierreExistente.baseDia),
          salarios: Number(cierreExistente.salarios), comisiones: Number(cierreExistente.comisiones),
          fecha: fechaStr,
          postCierre,
          conciliacionComisiones,
          observacionesComision: notasComisionCaja,
          correccionesGastos,
          horaCierre: cierreExistente.horaCierre?.toISOString() ?? null,
          netoCaja: Number(cierreExistente.netoCaja || 0),
          // #1264: la nota general solo se expone a ADMIN/CONTADOR (misma regla que la pantalla).
          ...(leeNotas && cierreExistente.observacion ? { observacion: cierreExistente.observacion } : {}),
          // #1183: el Reporte Jefes sale del mismo corte guardado que el PDF (misma función, sin recalcular).
          // #1222 fase 2: más la página 04 con lo que entró después del cierre (lectura en vivo, no cambia el corte).
          reporteJefes: construirReporteJefes(cierreGuardadoDesdeFila(cierreExistente, fechaStr), postCierre?.cobros ?? null),
        },
      })
    }

    const resumen = await prisma.$transaction(
      tx => construirResumenCierre(tx, fechaStr,true),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 },
    )
    // #631: ¿quien cierra puede confirmar los pagos digitales? Si no, el cierre solo dice quién los confirma.
    const userId = (authResult.user as { id?: string } | undefined)?.id
    const puede = await puedeConfirmarPagos(prisma, userId).catch(() => false)
    const quienes = puede ? [] : await listarConfirmadoresDePagos(prisma).catch(() => [] as string[])
    const confirmaPagos = { puede, nombre: quienes.length ? quienes.join(' o ') : null }
    // #796 fase 2: en un día pasado sin cierre guardado, el fiado «al corte» (fin del día de Bogotá) no baja porque hoy se
    // cobre. Se calcula fuera de la transacción del Cierre y nunca lanza: si falla, el Cierre sigue y la pantalla lo avisa.
    const fiadoAlCorte = await resumirFiadoDeDiaPasado(prisma, fechaStr, { guardado: false })
    // #1264: la referencia al pago de Nómina y las notas de pago (comisión y sueldo) viajan solo a ADMIN/CONTADOR
    // (misma regla que la nota general), y en una lectura APARTE: nunca en `pagosCaja`/`comisionesAuto`, que también
    // alimentan el imprimible y el Reporte Jefes.
    const cierreConFiltro = leeNotas
      ? resumen.cierre
      : {
          ...resumen.cierre,
          gastosDelDia: resumen.cierre.gastosDelDia ? gastosSinReferencia(resumen.cierre.gastosDelDia) : undefined,
        }
    const observacionesComision = leeNotas ? await leerObservacionesComisionCaja(prisma, resumen.cierre.comisionesAuto?.pagosCaja ?? []) : undefined
    let observacionesNomina: { nominaId: string; observacion: string }[] = []
    if (leeNotas) {
      const idsNomina = (resumen.cierre.gastosDelDia ?? []).map((g) => g.nominaId).filter((v): v is string => !!v)
      const nominas = idsNomina.length ? await prisma.nomina.findMany({
        where: { id: { in: idsNomina }, observacion: { not: null } }, select: { id: true, observacion: true },
      }) : []
      // #1264: misma canonización que la rama cerrada: espacios en los extremos o nota solo-espacios no es nota.
      observacionesNomina = nominas.filter((n) => normalizarObservacion(n.observacion) !== null)
        .map((n) => ({ nominaId: n.id, observacion: n.observacion ?? '' }))
    }
    return apiSuccess({ ...resumen, cierre: { ...cierreConFiltro, confirmaPagos, ...(fiadoAlCorte ? { fiadoAlCorte } : {}),
      ...(leeNotas ? { observacionesComision, observacionesNomina } : {}) } })
  } catch (error) {
    if (error instanceof CobrosSinConciliarError) return apiError(error.message, 409, {
      code: error.code, cobrosPendientes: error.cobros.map(({ referencia, importe }) => ({ referencia, importe })),
    })
    console.error('[cierre] GET failed:', error)
    return apiError('Error interno del servidor', 500)
  }
}


export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'ASISTENTE'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return apiError('JSON inválido', 400)
  }

  const parsed = CierreCreateSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(formatZodError(parsed.error), 400)
  }

  // #1219: sin el objeto de conteos la petición viene de una pantalla anterior a #1183 (no tiene los campos).
  // Se pide recargar; no se cierra. Una petición con el objeto incompleto sigue la validación de abajo.
  if (faltaObjetoConteos(parsed.data.conteosReporte)) {
    return apiError(MENSAJE_PANTALLA_DESACTUALIZADA, 400, { code: CODIGO_PANTALLA_DESACTUALIZADA })
  }

  // #1183: sin los tres conteos del Reporte Jefes no se cierra ni se genera el reporte. Vacío nunca es 0.
  const conteosReporte = validarConteosReporte(parsed.data.conteosReporte)
  if (!conteosReporte.ok) {
    return apiError(conteosReporte.mensaje, 400, {
      code: 'CONTEOS_REPORTE_INVALIDOS',
      fieldErrors: Object.fromEntries(Object.entries(conteosReporte.campos).map(([k, v]) => [k, [v]])),
    })
  }

  const fechaStr = parsed.data.fecha || getTodayString()
  const startOfDay = startOfDayInBogota(fechaStr)
  const nextDay = new Date(startOfDay.getTime() + 86_400_000)

  const userId = (authResult.user as { id?: string } | undefined)?.id

  const MAX_RETRIES = 3
  let lastError: Error | null = null

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const cierre = await prisma.$transaction(async (tx) => {
        // 1. Advisory lock por día (ADR-CONCURRENCIA-001, §6 "Cierre").
        await acquireAdvisoryLockTx(tx, 'CIERRE', startOfDay.toISOString())
        // Evita sellar un snapshot Serializable fijado mientras esperaba a
        // Producción: un cambio concurrente de esta fila dispara P2034.
        await marcarVersionProduccionCierre(tx, startOfDay)

        // 2. Validar el orden dentro del lock (#306, reglas del PO 2026-11-03):
        //    - un día YA cerrado no se cierra de nuevo (se valida abajo);
        //    - los días sin movimiento entre el cierre anterior y este se omiten solos y se pueden cerrar
        //      después, aunque ya exista un cierre posterior (cierre atrasado, sin huecos);
        //    - un día CON movimiento sin cerrar bloquea: nadie lo puede saltar (dejaría un hueco contable).
        const obligatoriosPrevios = await diasObligatoriosAntesDe(tx, fechaStr)
        if (obligatoriosPrevios.length > 0) throw new HuecoConOperacionError(obligatoriosPrevios)

        // 3. Double-check no cierre exists for this date
        const existing = await tx.cierreDia.findUnique({ where: { fecha: startOfDay } })
        if (existing) {
          throw new Error('CIERRE_YA_EXISTE')
        }

        // #688: la base de caja es la ingresada para esa fecha. Sin ella, o si la que mandó la pantalla ya no es
        // la vigente (alguien la editó), no se cierra: el efectivo que debe haber saldría de un dato viejo o inventado.
        await exigirBaseVigente(tx, fechaStr, parsed.data.baseDia)

        // #740: el stock inicial del día tampoco se acepta de la pantalla. Se recalcula aquí, dentro del lock y con
        // el mismo resolutor del alta (#545/#668), y se contrasta con el que la pantalla declara tener.
        // Un cierre atrasado del día anterior pudo moverlo después de que la pantalla cargó.
        //
        // El inicial de la JORNADA es el ancla: el stock final del último cierre confirmado anterior. NO se le suman
        // las producciones del día —esas ya están dentro de `prodAgua`/`prodHielo` del propio cierre, y sumarlas aquí
        // contaría el mismo trabajo dos veces—. Distinto es el inicial de un REGISTRO, que sí incorpora lo producido
        // antes por otros turnos; esa suma vive en el alta y en el PUT, no en el cierre.
        const anclaCierre = await resolverStockInicial(tx, startOfDay)
        const fechaIncierta = Object.values(anclaCierre.incertidumbreProduccion??{}).filter((f):f is string=>!!f).sort()[0]
        if(fechaIncierta)throw new Error('BODEGA_PRODUCCION_INCIERTA:'+fechaIncierta)
        const stockIniVigenteAgua = anclaCierre.stockIniAgua
        const stockIniVigenteHielo = anclaCierre.stockIniHielo
        const stockIniVigenteBotellon = anclaCierre.stockIniBotellon
        exigirStockInicialVigente(
          parsed.data.stockInicialEsperado,
          { stockIniAgua: stockIniVigenteAgua, stockIniHielo: stockIniVigenteHielo, stockIniBotellon: stockIniVigenteBotellon },
        )

        // #1029 HU-03: sin producción reportada ese día y sin «Ese día no se produjo», no se cierra. Se cuenta aquí,
        // dentro del lock: la pantalla pudo ver una producción que alguien borró después.
        await exigirProduccionReportada(tx, { fecha: fechaStr, hoy: getTodayString(), sinProduccion: parsed.data.sinProduccion })
        // #1207: con producción, la última debe traer el conteo final de agua y de hielo. Si falta, se completa en
        // Producción; el cierre no guarda 0 en su lugar (pasaría al stock inicial del día siguiente).
        await exigirConteoFinalReportado(tx, { fecha: fechaStr, hoy: getTodayString() })

        // 4. Verify no open embarques
        const embarquesAbiertos = await tx.embarque.count({
          where: whereEmbarquesPendientesCierreDia({ gte: startOfDay, lt: nextDay }),
        })
        if (embarquesAbiertos > 0) {
          throw new Error('EMBARQUES_ABIERTOS')
        }

        // #511/#513: el snapshot completo sale del mismo resumen que el preview,
        // dentro de esta transacción. No se guardan cifras aportadas por el navegador.
        // #885: el desglose por precio de lo entregado ya viene del resumen (misma lectura que «Entregado hoy»);
        // se guarda dentro de `datosReporteJefes` y no se duplica en el resto del snapshot.
        const { cierre: { entregadoPorPrecio, huellaEfectivo: huellaVigente, baseArqueo: _baseArqueo, inventarioUbicaciones, ...resumen } } = await construirResumenCierre(tx, fechaStr, true)
        const { totalVentas, cobrado, fiado, efectivo, transferencia, nequi, daviplata, bono, cobroVentasHoy, cobroCartera } = resumen
        const gastosTotal = resumen.totalGastos
        const comisiones = resumen.comisionesAuto
        // #305: solo los salarios pagados en EFECTIVO salen de la caja; sin indicarlo se asume todo.
        // #644: ya no se captura a mano. Los sueldos pagados en efectivo salen como gasto de nómina (#641), ya incluido en
        // `gastosTotal`; lo que mande un cliente antiguo en `salarios` se ignora para no restarlo dos veces.
        const salariosEfectivo = 0
        const netoCaja = calcularNetoCierre({
          baseDia: parsed.data.baseDia, cobroVentasHoy, cobroCartera,
          totalGastos: gastosTotal, comisiones: comisiones.total, salarios: salariosEfectivo,
        })
        // #601: el conteo del efectivo se compara con el efectivo esperado en la caja física
        // (sin Nequi, transferencias ni demás pagos digitales), no con el neto total.
        const efectivoEsperado = calcularEfectivoEsperado({
          baseDia: parsed.data.baseDia, efectivoPagos: efectivo, cobroCarteraEfectivo: resumen.cobroCarteraEfectivo, abonosDeudaEfectivo: resumen.abonosDeudaEfectivo,
          totalGastos: gastosTotal, gastosCajaCalculados: resumen.gastosCajaCalculados, comisiones: comisiones.total, salariosEfectivo,
        })
        // El nuevo cliente acredita el corte exacto: protege incluso cambios
        // de igual saldo neto. Los clientes anteriores con expectativa numérica
        // deben refrescar antes de confirmar; no se inventa evidencia histórica.
        if (parsed.data.huellaEfectivoConfirmada !== undefined &&
            parsed.data.huellaEfectivoConfirmada !== huellaVigente) {
          throw new Error('EFECTIVO_ESPERADO_CAMBIO')
        }
        if (parsed.data.efectivoEsperadoConfirmado !== undefined &&
          Math.round(parsed.data.efectivoEsperadoConfirmado * 100) !== Math.round(efectivoEsperado * 100)) {
          throw new Error('EFECTIVO_ESPERADO_CAMBIO')
        }
        if (parsed.data.efectivoEsperadoConfirmado !== undefined && !parsed.data.huellaEfectivoConfirmada) {
          throw new Error('EFECTIVO_HUELLA_FALTANTE')
        }
        const arqueo = leerArqueoDeclarado(parsed.data.reporte, efectivoEsperado)
        // #1029 HU-03-B: el inventario final lo calcula el servidor (último conteo − lo que salió después + lo que volvió,
        // nunca negativo). Si no cuadra, se cierra igual con justificación y queda un caso por producto para revisar.
        const prodR = resumen.produccion
        const perdidas = (f: number, r: number, c: number) => f + r + c
        const esperadoInventario = {
          PACA_AGUA: stockIniVigenteAgua + (prodR?.prodAgua ?? 0) - resumen.aguaVendida
            - perdidas(prodR?.filtradasAgua ?? 0, prodR?.rotasAgua ?? 0, prodR?.consumoInternoAgua ?? 0) + resumen.ajustesInventario.agua,
          PACA_HIELO: stockIniVigenteHielo + (prodR?.prodHielo ?? 0) - resumen.hieloVendido
            - perdidas(prodR?.filtradasHielo ?? 0, prodR?.rotasHielo ?? 0, prodR?.consumoInternoHielo ?? 0) + resumen.ajustesInventario.hielo,
          BOTELLON: stockIniVigenteBotellon + (prodR?.botellonesLlenados ?? 0) - resumen.botellonVendido + resumen.ajustesInventario.botellon,
        }
        const sinEvidencia = (Object.keys(resumen.inventario ?? {}) as Array<keyof typeof resumen.inventario>).filter(p => resumen.inventario?.[p]?.incierta)
        if (sinEvidencia.length) throw new InventarioSinEvidenciaError(sinEvidencia)
        const guardarInventario = resolverInventarioAGuardar({
          inventario: parsed.data.sinProduccion ? {} : resumen.inventario,
          declarado: { PACA_AGUA: parsed.data.stockFinAgua, PACA_HIELO: parsed.data.stockFinHielo, BOTELLON: parsed.data.stockFinBotellon },
          esperado: esperadoInventario,
          justificacion: parsed.data.justificacionInventario,
        })
        const casosInventario = await abrirCasosInventario(tx, {
          fecha: fechaStr, marcados: guardarInventario.marcados, inventario: resumen.inventario, ubicaciones: inventarioUbicaciones,
          justificacion: guardarInventario.justificacion,
        })
        // #1183: lo que el Reporte Jefes necesita y el resumen no guarda: los conteos confirmados y las ventas
        // entregadas del día por precio y canal (misma valoración que el dashboard, #883). Se guarda una vez aquí;
        // la pantalla y el PDF lo leen después sin recalcular. #885: sale de la misma lectura que «Entregado hoy»;
        // si esa lectura falla, el resumen falla y el cierre no se guarda (no se guarda una cifra sin verificar).
        const datosReporteJefes: DatosReporteJefesGuardados = {
          version: 1,
          conteos: conteosReporte.conteos,
          ventasPorPrecio: entregadoPorPrecio.desglose,
          ventasSinPrecio: entregadoPorPrecio.sinPrecio,
        }
        // #1264: `nominaId` es una referencia de lectura del desglose del día abierto; no se persiste en el snapshot
        // `reporte`. Se conserva `gastosDelDia` tal como lo lee el Reporte Jefes, solo sin la referencia nueva.
        const resumenParaReporte = {
          ...resumen,
          gastosDelDia: gastosSinReferencia(resumen.gastosDelDia),
        }
        const reporteData = {
          ...resumenParaReporte, ...arqueo, _version: '2.3', netoCaja, efectivoEsperado,
          baseDia: parsed.data.baseDia, salarios: 0, comisiones: comisiones.total,
          salariosEfectivo, salariosOtrosMedios: 0, datosReporteJefes,
          // #1029 HU-03-B: el inventario final se calculó con la regla nueva; el día siguiente le resta lo que salió de la
          // fábrica después de este cierre (los cierres anteriores no traen la marca y no cambian).
          inventarioCalculadoV1: true,
          // #1029 HU-03-B: evidencia del inventario guardado: si se marcó, por qué y qué casos abrió.
          inventarioMarcado: guardarInventario.marcados.length > 0
            ? { justificacion: guardarInventario.justificacion, marcados: guardarInventario.marcados, casos: casosInventario }
            : null,
        }

        // 8. Create cierre
        const nuevoCierre = await tx.cierreDia.create({
          data: {
            fecha: startOfDay,
            numPedidos: resumen.numPedidos,
            totalVentas,
            cobrado,
            fiado,
            efectivo,
            transferencia,
            nequi,
            daviplata,
            bono,
            baseDia: parsed.data.baseDia,
            comisiones: comisiones.total,
            salarios: 0,
            gastos: gastosTotal,
            // #740: se persiste el inicial que el servidor verificó, nunca el que manda el navegador.
            // Si el cliente no declaró nada (compatibilidad), se respeta su valor como antes.
            stockIniAgua: parsed.data.stockInicialEsperado ? stockIniVigenteAgua : parsed.data.stockIniAgua,
            prodAgua: parsed.data.prodAgua,
            stockFinAgua: guardarInventario.stockFin.PACA_AGUA ?? parsed.data.stockFinAgua,
            stockIniHielo: parsed.data.stockInicialEsperado ? stockIniVigenteHielo : parsed.data.stockIniHielo,
            prodHielo: parsed.data.prodHielo,
            stockFinHielo: guardarInventario.stockFin.PACA_HIELO ?? parsed.data.stockFinHielo,
            // #618: NULL si el cliente no manda botellones (cierre anterior a este cambio)
            stockIniBotellon: parsed.data.stockInicialEsperado && parsed.data.stockIniBotellon != null ? stockIniVigenteBotellon : (parsed.data.stockIniBotellon ?? null),
            prodBotellon: parsed.data.prodBotellon ?? null,
            stockFinBotellon: guardarInventario.stockFin.BOTELLON ?? null,
            aguaVendida: resumen.aguaVendida,
            hieloVendido: resumen.hieloVendido,
            botellonVendido: resumen.botellonVendido,
            bolsaAguaVendida: resumen.bolsaAguaVendida,
            bolsaHieloVendida: resumen.bolsaHieloVendida,
            netoCaja,
            cerradoPor: userId,
            horaCierre: nowInBogota(),
            reporte: JSON.parse(JSON.stringify(reporteData)) as Prisma.InputJsonValue,
            // #1264: observación general opcional del cierre, en columna propia (fuera del JSON `reporte`).
            observacion: parsed.data.observacion ?? null,
          },
        })

        // 9. Audit — F1 (ADR-CONCURRENCIA-001 / contrato §51): dentro de la
        // MISMA transacción del cierre. Antes corría post-commit con
        // `.catch(console.error)` → un cierre podía quedar sin evidencia.
        // Si la auditoría falla, el cierre hace rollback atómico.
        await logAudit({
          entidad: 'CierreDia',
          registroId: nuevoCierre.id,
          accion: 'CREATE',
          datos: { fecha: nuevoCierre.fecha, totalVentas: nuevoCierre.totalVentas, cerradoPor: userId,
            // #1264: solo presencia; el texto de la observación no va a la auditoría.
            observacionPresente: nuevoCierre.observacion !== null },
          usuarioId: userId,
        }, tx)

        return nuevoCierre
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 15000,
      })

      void notifyEvent(NotificationEventType.CIERRE_DIA_COMPLETADO, {
        title: 'Cierre del día completado',
        body: `Se cerró el día ${cierre.fecha.toISOString().slice(0, 10)}. Entregado: $${Number(cierre.totalVentas).toLocaleString()}.`,
        url: `/cierre?fecha=${cierre.fecha.toISOString().slice(0, 10)}`,
        tag: `cierre-${cierre.id}`,
      })

      // #1264: la respuesta del POST no lleva la observación para nadie; la pantalla relee por GET según rol.
      void publishRealtimeEvent('caja.updated', 'efectivo').catch(() => {})
      return apiSuccess({ cierre: { ...cierre, observacion: undefined } }, 201)

    } catch (error) {
      if (error instanceof CobrosSinConciliarError) return apiError(error.message, 409, {
        code: error.code, cobrosPendientes: error.cobros.map(({ referencia, importe }) => ({ referencia, importe })),
      })
      if (error instanceof Error && error.message.startsWith('Arqueo inválido')) return apiError(error.message, 400)
      lastError = error instanceof Error ? error : new Error(String(error))

      // Prisma 6 entrega P2034 en `code`; su mensaje puede no contenerlo.
      // Reusar el criterio de serializable.ts para no fallar al coincidir con un pago.
      if ((error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
        || lastError.message.includes('P2034')) {
        if (attempt < MAX_RETRIES - 1) continue
      }

      // Known business errors
      if (error instanceof HuecoConOperacionError) {
        const lista = error.dias.map((d) => d.fecha).join(', ')
        return apiError(
          `Hay días sin cerrar que tuvieron movimientos (${lista}). Ciérralos primero.`,
          400,
          { code: 'CIERRE_HUECO', formErrors: error.dias.map((d) => `${d.fecha}: ${d.operaciones} registros`) },
        )
      }
      if (error instanceof BaseFaltanteError) {
        return apiError(`Falta la base de caja del ${error.fecha}. Ingrésala antes de cerrar el día.`, 422, { code: 'BASE_FALTANTE' })
      }
      if (error instanceof BaseCambioError) {
        return apiError('La base de caja cambió mientras revisabas. Revisa los números y confirma de nuevo.', 409, {
          code: 'BASE_CAMBIO', impacto: { baseVigente: error.baseVigente, baseEnviada: error.baseEnviada },
        })
      }
      // #740: el inicial del día cambió mientras revisabas (un cierre atrasado del día anterior). No se cierra
      // con un dato que el servidor ya sabe viejo: se devuelve antes/ahora por producto. Un conflicto no deja
      // escritura, auditoría de éxito ni notificación.
      if (error instanceof StockInicialCambioError) {
        return apiError(
          'Cambió el stock inicial de este día. Revisa el nuevo valor antes de cerrar.',
          409,
          { code: 'STOCK_INICIAL_CAMBIO', impacto: error.impacto as unknown as Record<string, number | string> },
        )
      }
      if(error instanceof Error && error.message.startsWith('BODEGA_PRODUCCION_INCIERTA:')){
        const fecha=error.message.split(':')[1]
        return apiError(mensajeProduccionSinVerificar(fecha),409,{code:'BODEGA_PRODUCCION_INCIERTA',impacto:{fecha}})
      }
      if (error instanceof InventarioSinEvidenciaError) return apiError('Hay cargas de embarque sin verificar. Revisa su historial antes de cerrar; no se registró un faltante.', 409, { code: error.code, productos: error.productos })
      if (error instanceof InventarioCambioError) {
        return apiError('Salieron o volvieron pacas mientras cerrabas. Revisa el inventario calculado y confirma de nuevo.', 409, {
          code: error.code,
          impacto: Object.fromEntries(Object.entries(error.impacto).flatMap(([p, v]) => [[`${p}_antes`, v.antes], [`${p}_ahora`, v.ahora]])),
        })
      }
      if (error instanceof JustificacionInventarioError) {
        return apiError('El inventario no cuadra. Escribe por qué para cerrar; quedará en la lista para revisar.', 422, {
          code: error.code, productos: error.productos,
        })
      }
      if (error instanceof ConteoFinalFaltanteError) {
        return apiError('Falta el conteo final de la producción de este día. Agrégalo en Producción y vuelve a cerrar.', 422, { code: 'CONTEO_FINAL_FALTANTE' })
      }
      if (error instanceof ProduccionFaltanteError) {
        return apiError('Falta reportar la producción de este día. Regístrala o marca «Ese día no se produjo».', 422, { code: 'PRODUCCION_FALTANTE' })
      }
      if (lastError.message === 'EFECTIVO_HUELLA_FALTANTE') {
        return apiError('Actualiza la página y confirma de nuevo el conteo del efectivo.', 409, { code: 'EFECTIVO_HUELLA_FALTANTE' })
      }
      if (lastError.message === 'EFECTIVO_ESPERADO_CAMBIO') {
        return apiError('Hubo movimientos de efectivo mientras revisabas. Revisa el conteo y confirma de nuevo.', 409, { code: 'EFECTIVO_ESPERADO_CAMBIO' })
      }
      if (lastError.message === 'CIERRE_YA_EXISTE') {
        return apiError('Ya existe un cierre para esta fecha', 409)
      }
      if (lastError.message === 'EMBARQUES_ABIERTOS') {
        return apiError('Hay embarques abiertos que deben cerrarse primero', 400)
      }

      break
    }
  }

  console.error('[cierre] POST failed after retries:', lastError)
  return apiError('Error interno del servidor', 500)
}
