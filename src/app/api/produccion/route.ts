import { diferenciaFisica } from '@/lib/produccion-conteo'
import { correccionesDocumentalesEnRango } from '@/lib/conciliacion-carga'
import { revisarDiferenciaDocumental, revisarDiferenciaProduccionTardia, revisionConteoGuardada, type ProduccionRevisionTurno } from '@/lib/conteo-conciliacion-carga'
import { construirFiltroProduccion } from '@/lib/produccion-filtros'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { Prisma, type Turno } from '@prisma/client'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ProduccionCreateSchema } from '@/lib/validators'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { getVentasDelDia, type VentasDelDia } from '@/lib/ventas'
import { calcComSellador, itemBotellon } from '@/lib/comisiones'
import { esperadoEnBodega, huellaBodega, leerFotoBodega, exigirFotoBodegaCierta, mensajeProduccionSinVerificar } from '@/lib/produccion-bodega'
import { resolverTarifaProduccion, resolverTarifasProduccionLote, resumenTarifa, TarifaNoInterpretableError } from '@/lib/produccion-tarifa'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import { netoPrevioDelDia, type ProduccionPrevia } from '@/lib/produccion-previas'
import { dateRangeForDay, dayInBogota, startOfDayInBogota, todayInBogota } from '@/lib/date-helpers'
import { captureApiError, addApiBreadcrumb } from '@/lib/sentry-helpers'
import { publishRealtimeEvent } from '@/lib/realtime'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { marcarVersionProduccionCierre } from '@/lib/produccion-cierre-version'
import { coincideProduccionPersistida, huellaCreacionProduccion } from '@/lib/produccion-idempotencia'
import { EquipoProduccionError, validarEquipoTurno } from '@/lib/equipo-produccion-db'
import { ROLES_GESTION_PRODUCCION, ROLES_LECTURA_PRODUCCION, trabajadorVisibleProduccion } from '@/lib/produccion-acceso'

const MAX_RETRIES = 3

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(ROLES_LECTURA_PRODUCCION, authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    const { searchParams } = new URL(request.url)
    // #630 F4A: `fecha` (un día, como siempre) o `desde`/`hasta`, más `trabajadorId` y `turno`. Sin parámetros: hoy.
    const filtro = construirFiltroProduccion(searchParams, todayInBogota())
    if (!filtro.ok) return apiError(filtro.error, 400)
    // #1306: el sellador solo lee su propio historial, aunque pida el de otro.
    const propio = await trabajadorVisibleProduccion(prisma, authResult.user as { id?: string; role?: string })
    if (propio !== null) filtro.where.trabajadorId = propio

    const registros = await prisma.produccion.findMany({
      where: filtro.where,
      orderBy: [{ fecha: 'asc' }, { turno: 'asc' }],
      include: {
        trabajador: true, items: true,
        // #630 F4B-2: quién acompañó al sellador (para «con Ana y Luis» y para corregir el equipo).
        participantes: { orderBy: { createdAt: 'asc' }, select: { trabajadorId: true, empaco: true, entubo: true, montoPacaAgua: true, extraPacaAgua: true, montoPacaHielo: true, extraPacaHielo: true, comision: true, trabajador: { select: { nombre: true } } } },
      },
    })
    // #630 F4A: días del rango con cierre confirmado (el historial los muestra en solo lectura).
    const cierres = await prisma.cierreDia.findMany({ where: { fecha: { gte: filtro.where.fecha.gte, lt: filtro.where.fecha.lt } }, select: { fecha: true, reporte: true } })
    // #630 F4B-1: qué tarifa le corresponde a cada registro (la vigente en su fecha). `null` = no se pudo determinar: no se muestra nada.
    const tarifas = await resolverTarifasProduccionLote(prisma, registros.map((r) => ({ trabajadorId: r.trabajadorId, dia: dayInBogota(r.fecha) })))
    const resumenCerrado = new Map(cierres.map(c=>[dayInBogota(c.fecha),c.reporte]))
    const abiertos=registros.filter(r=>!resumenCerrado.has(dayInBogota(r.fecha)))
    const correcciones=abiertos.length ? await correccionesDocumentalesEnRango(prisma,
      startOfDayInBogota(dayInBogota(abiertos[0].fecha)),dateRangeForDay(dayInBogota(abiertos[abiertos.length-1].fecha)).lt) : []
    // Si el historial tiene filtros, la diferencia de un conteo igualmente
    // depende de la jornada completa. Solo se devuelven los registros visibles.
    const jornadasParaRevision= abiertos.length && (filtro.where.trabajadorId || filtro.where.turno) ?
      await prisma.produccion.findMany({where:{fecha:{in:[...new Set(abiertos.map(r=>r.fecha.toISOString()))].map(f=>new Date(f))}},select:{
        id:true,fecha:true,createdAt:true,turno:true,conteoFinalAlcance:true,items:{select:{producto:true,producido:true,rotas:true,filtradas:true,consumoInterno:true}}
      }}) : abiertos
    const porJornada=new Map<string,ProduccionRevisionTurno[]>()
    for(const p of jornadasParaRevision){
      const d=dayInBogota(p.fecha)
      const otros=porJornada.get(d)??[]
      otros.push(p);porJornada.set(d,otros)
    }
    const produccion = registros.map((r) => {
      const t = tarifas.get(`${r.trabajadorId}|${dayInBogota(r.fecha)}`)
      // El historial cerrado retiene exactamente sus cifras originales. En
      // jornada abierta, la corrección se presenta aparte del valor guardado.
      const dia=dayInBogota(r.fecha)
      const cerrado=resumenCerrado.has(dia)
      const items=r.items.map(i=>{
        if(i.stockFinFisico===null)return i
        const revision=cerrado ? revisionConteoGuardada(resumenCerrado.get(dia)??null,i.producto,r.id,i.diferencia) :
          revisarDiferenciaProduccionTardia(revisarDiferenciaDocumental({producto:i.producto,inicio:startOfDayInBogota(dia),
            conteoAt:i.conteoFinalAt,registradoAt:r.createdAt,diferencia:i.diferencia,fotoBodega:i.fotoBodega,correcciones}),
            {produccion:r,producto:i.producto,inicio:startOfDayInBogota(dia),conteoAt:i.conteoFinalAt,fotoBodega:i.fotoBodega,registros:porJornada.get(dia)??[]})
        return revision?.corregida || revision?.sinEvidencia ? {...i,diferenciaRevision:revision} : i
      })
      return { ...r, items, tarifaComision: t ? resumenTarifa(t) : null }
    })
    return apiSuccess({ produccion, diasCerrados: cierres.map((c) => dayInBogota(c.fecha)) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching produccion:')
    return apiError('Error', 500)
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(ROLES_GESTION_PRODUCCION, authResult)
  if (roleCheck instanceof Response) return roleCheck

  const userId = (authResult.user as { id?: string } | undefined)?.id
  const userRol = (authResult.user as { rol?: string } | undefined)?.rol
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? null
  const userAgent = request.headers.get('user-agent') ?? null

  addApiBreadcrumb('produccion.POST start', { userId, hasBody: true })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return apiError('JSON inválido', 400)
  }
  
  const parsed = ProduccionCreateSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(formatZodError(parsed.error), 400)
  }

  // FASE 1 (ADR-IDEMPOTENCIA-001): el dedup por offlineId se movió DENTRO del
  // lock. Antes corría acá con el cliente global, fuera del $transaction → dos
  // requests concurrentes con el mismo offlineId pasaban el findUnique (null)
  // y el segundo caía en P2002 → 409 no idempotente. Ahora el dedup corre
  // dentro del lock (ver callback del $transaction).

  // Parsear items: separar por producto
  const itemAgua = parsed.data.items.find(i => i.producto === 'PACA_AGUA')!
  const itemHielo = parsed.data.items.find(i => i.producto === 'PACA_HIELO')!

  const prodAgua = Math.round((itemAgua.conteoA + itemAgua.conteoB) / 2)
  const prodHielo = Math.round((itemHielo.conteoA + itemHielo.conteoB) / 2)

  // FIX 1.6: fecha truncada a medianoche Bogotá para que
  // @@unique([trabajadorId, fecha, turno]) funcione como "1 por día"
  // #645: con `fecha` (cierre atrasado) la producción se registra en ese día, hasta 30 días atrás y nunca en el futuro (#899).
  const hoy = todayInBogota()
  const diaProduccion = parsed.data.fecha ?? hoy
  // La ventana de 30 días solo aplica a ALTAS NUEVAS: dedup primero bajo
  // lock para no rechazar reintentos offline de hechos históricos intactos.
  const fechaProduccion = startOfDayInBogota(diaProduccion)
  // #746 / #630 F1: día semiabierto [inicio, inicio del siguiente) en Bogotá.
  // El fin inclusivo 23:59:59.999 con `lt` dejaba fuera el último instante.
  const { gte: startOfDay, lt: endOfDay } = dateRangeForDay(diaProduccion)

  // La comprobación de Cierre se realiza DENTRO de la transacción, bajo
  // CIERRE:fecha. El precheck externo permitía una carrera con Cierre.

  // #630: no leer ventas ni producciones previas antes del lock; una entrega
  // confirmada durante la espera debe reflejarse en el cuadre guardado.
  type PreviaTurno = ProduccionPrevia & { trabajadorId: string; turno: Turno }

  // #645: «Jornada completa» no convive con otro turno del mismo sellador ese día.
  const conflictoJornada = (prev: PreviaTurno[]) => prev
    .filter((p) => p.trabajadorId === parsed.data.trabajadorId)
    .some((p) => (parsed.data.turno === 'JORNADA') !== (p.turno === 'JORNADA'))
  // FIX 1.5: validar server-side que obs esté presente si hay diferencia
  const perdidasAgua = itemAgua.rotas + itemAgua.filtradas + itemAgua.consumoInterno
  const perdidasHielo = itemHielo.rotas + itemHielo.filtradas + itemHielo.consumoInterno

  // #645: el stock del día es uno solo. Con producciones previas del mismo día, lo que ya produjeron (menos sus pérdidas)
  // pasa a ser parte del stock inicial de esta, para que el cuadre del día no cuente dos veces ni olvide nada.
  // #668: se calcula DOS veces — acá para avisar pronto, y otra vez dentro del lock con lo que haya en ese momento, que es lo
  // que se guarda. Si no, dos selladores a la vez guardarían el mismo inicial sin ver lo del otro.
  // #1029 HU-03-B: `ajustes` = correcciones de revisión que entraron en este día; suman al esperado, no al inicial.
  const cuadrar = (prev: PreviaTurno[], base: Awaited<ReturnType<typeof resolverStockInicial>>, ventas: VentasDelDia, foto: Awaited<ReturnType<typeof leerFotoBodega>>) => {
    const stockIniAgua = base.stockIniAgua + netoPrevioDelDia(prev, 'PACA_AGUA')
    const stockIniHielo = base.stockIniHielo + netoPrevioDelDia(prev, 'PACA_HIELO')
    // #618: botellones llenos (sin pérdidas): lo llenado por las producciones anteriores del día suma al inicial.
    const stockIniBotellon = base.stockIniBotellon + netoPrevioDelDia(prev, 'BOTELLON')
    const stockFinEsperadoAgua = esperadoEnBodega(stockIniAgua, prodAgua, foto.porProducto('PACA_AGUA'))
    const stockFinEsperadoHielo = esperadoEnBodega(stockIniHielo, prodHielo, foto.porProducto('PACA_HIELO'))
    const diferenciaAgua = diferenciaFisica(stockFinEsperadoAgua, itemAgua.stockFinFisico, perdidasAgua)
    const diferenciaHielo = diferenciaFisica(stockFinEsperadoHielo, itemHielo.stockFinFisico, perdidasHielo)
    // #618: inventario de botellones llenos. Sin conteo se asume que cuadra (clientes anteriores).
    const stockFinEsperadoBotellon = esperadoEnBodega(stockIniBotellon, parsed.data.botellonesLlenados, foto.porProducto('BOTELLON'))
    const stockFinFisicoBotellon = parsed.data.stockFinBotellones ?? stockFinEsperadoBotellon
    const itemBot = itemBotellon(parsed.data.botellonesLlenados, 0, ventas.botellonVendido, { stockIni: stockIniBotellon, stockFinFisico: stockFinFisicoBotellon })
    const diferenciaBotellon = stockFinEsperadoBotellon - stockFinFisicoBotellon
    const hayDiferencia = diferenciaAgua !== 0 || diferenciaHielo !== 0 || diferenciaBotellon !== 0
    return {
      stockIniAgua, stockIniHielo, stockFinEsperadoAgua, stockFinEsperadoHielo, diferenciaAgua, diferenciaHielo, itemBot: { ...itemBot, stockFinEsperado: stockFinEsperadoBotellon, diferencia: diferenciaBotellon }, hayDiferencia,
    }
  }
  // Esta validación se hace dentro del lock para no impedir un replay legítimo
  // cuyo entorno (ventas/stock) pudo haber cambiado después del primer guardado.
  const obsTrim = (parsed.data.obs || '').trim()
  const huellaEntrada = huellaCreacionProduccion(parsed.data, fechaProduccion)

  let lastError: Error | null = null

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const { produccion, deduped, tarifaComision } = await prisma.$transaction(
        async (tx) => {
          // FIX 1.1: advisory lock para serializar inserciones concurrentes.
          // Usamos ReadCommitted (default) porque el lock ya serializa.
          // Serializable + advisory lock juntos causan P2034 innecesarios.
          // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:produccion` en lugar
          // del entero fijo 8 (que colisionaba con NC).
          // Orden único de locks: CIERRE:fecha → SECUENCIA:produccion.
          // Ambos POST y PUT respetan este orden y el cierre usa CIERRE:fecha.
          await acquireAdvisoryLockTx(tx, 'CIERRE', fechaProduccion.toISOString())
          await acquireAdvisoryLockTx(tx, 'SECUENCIA', 'produccion')

          // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por offlineId DENTRO del lock.
          // Un replay con el mismo offlineId retorna el registro existente sin
          // re-crear ni caer en P2002.
          if (parsed.data.offlineId) {
            const existente = await tx.produccion.findUnique({
              where: { offlineId: parsed.data.offlineId },
              include: { items: true, trabajador: true },
            })
            if (existente) {
              // Los registros nuevos conservan la huella del request original en
              // Historial. El fallback se usa solo para producción histórica.
              const auditoria = await tx.historial.findFirst({
                where: { entidad: 'Produccion', registroId: existente.id, accion: 'CREATE' },
                orderBy: { fecha: 'asc' },
                select: { datos: true },
              })
              let huellaOriginal: string | null = null
              if (auditoria) {
                try {
                  const datos = JSON.parse(auditoria.datos) as Record<string, unknown>
                  if (typeof datos._idempotencyHash === 'string') huellaOriginal = datos._idempotencyHash
                } catch {
                  // Historial legado inválido: comparar los campos persistidos.
                }
              }
              // Sin fecha explícita, el primer intento fijó la fecha en el
              // servidor. Un reintento tras medianoche sigue siendo el MISMO
              // alta; no debe compararse con la fecha actual del segundo envío.
              const fechaOriginalParaReplay = parsed.data.fecha ? fechaProduccion : existente.fecha
              const huellaReplay = huellaCreacionProduccion(parsed.data, fechaOriginalParaReplay)
              const coincide = huellaOriginal !== null
                ? huellaOriginal === huellaReplay
                : coincideProduccionPersistida(existente, parsed.data, fechaOriginalParaReplay)
              if (!coincide) throw new Error('OFFLINE_ID_CONFLICTO')
              return { deduped: true as const, produccion: existente, tarifaComision: null }
            }
          }

          // Reintentos genuinos (mismo offlineId y misma huella) ya
          // retornaron arriba. Aplicar el límite al ALTA, nunca al replay.
          // Volver a leer el día actual por si cruzó medianoche esperando lock.
          if (parsed.data.fecha) {
            const motivo = motivoFechaProduccionInvalida(diaProduccion, todayInBogota())
            if (motivo) throw new Error(motivo)
          }

          // Un alta nueva de un día cerrado jamás puede entrar después del
          // cierre: se comprueba en la misma tx protegida por CIERRE:fecha.
          const cierreVigente = await tx.cierreDia.findUnique({
            where: { fecha: fechaProduccion }, select: { id: true },
          })
          if (cierreVigente) throw new Error('DIA_CERRADO')

          // Re-validar duplicado dentro del lock (defense in depth).
          // Como el lock se libera al hacer COMMIT, los requests posteriores
          // verán el registro creado.
          const existing = await tx.produccion.findFirst({
            where: {
              trabajadorId: parsed.data.trabajadorId,
              fecha: { gte: startOfDay, lt: endOfDay },
              turno: parsed.data.turno,
            },
          })
          if (existing) {
            throw new Error('PRODUCCION_DUPLICADA')
          }

          // #668: lo que se guarda se calcula AQUÍ, con el lock tomado y lo que ya esté confirmado. Lo calculado antes del lock
          // pudo quedar viejo si otro sellador guardó entre la lectura y este punto.
          const previasTx = await tx.produccion.findMany({
            where: { fecha: fechaProduccion },
            select: { trabajadorId: true, turno: true, items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true } } },
          })
          if (conflictoJornada(previasTx)) throw new Error('JORNADA_CON_OTRO_TURNO')
          const baseTx = await resolverStockInicial(tx, parsed.data.fecha ? fechaProduccion : undefined)
          const ventasTx = await getVentasDelDia(new Date(fechaProduccion.getTime() + 12 * 3_600_000), tx)
          const foto = await leerFotoBodega(tx, fechaProduccion, new Date(), baseTx.incertidumbreFisica,baseTx.incertidumbreProduccion)
          const cuadre = cuadrar(previasTx, baseTx, ventasTx, foto)
          exigirFotoBodegaCierta([
            ...(itemAgua.stockFinFisico!=null?[foto.porProducto('PACA_AGUA')]:[]),
            ...(itemHielo.stockFinFisico!=null?[foto.porProducto('PACA_HIELO')]:[]),
            ...(parsed.data.stockFinBotellones!==undefined?[foto.porProducto('BOTELLON')]:[]),
          ])
          const espera = parsed.data.huellaBodegaEsperada
          if (espera) {
            const cambios = [
              ['agua', itemAgua.stockFinFisico != null, huellaBodega(cuadre.stockIniAgua, foto.porProducto('PACA_AGUA'))],
              ['hielo', itemHielo.stockFinFisico != null, huellaBodega(cuadre.stockIniHielo, foto.porProducto('PACA_HIELO'))],
              ['botellon', parsed.data.stockFinBotellones !== undefined, huellaBodega(baseTx.stockIniBotellon + netoPrevioDelDia(previasTx, 'BOTELLON'), foto.porProducto('BOTELLON'))],
            ] as const
            if (cambios.some(([p, contado, vigente]) => contado && espera[p] !== vigente)) throw new Error('BODEGA_CAMBIO_CONCURRENTE')
          }
          const conteoAt = foto.corte
          if (cuadre.hayDiferencia && obsTrim === '') throw new Error('OBS_REQUERIDA')

          const trabajador = await tx.trabajador.findUnique({
            where: { id: parsed.data.trabajadorId },
            select: {
              comPacaAgua: true,
              comPacaHielo: true,
              comBotellon: true,
              rol: true,
            },
          })

          if (!trabajador) {
            throw new Error('TRABAJADOR_NO_ENCONTRADO')
          }
          if (trabajador.rol !== 'SELLADOR') {
            throw new Error('TRABAJADOR_NO_SELLADOR')
          }

          // #645: el sellador comisiona por los botellones LLENADOS (los que digita), no por los vendidos.
          // #630 F4B-1: la tarifa es la vigente en la FECHA de la producción (ledger), no la de hoy.
          const tarifaAplicada = await resolverTarifaProduccion(tx, parsed.data.trabajadorId, dayInBogota(fechaProduccion), {
            comPacaAgua: Number(trabajador.comPacaAgua), comPacaHielo: Number(trabajador.comPacaHielo), comBotellon: Number(trabajador.comBotellon),
          })
          const comSell = calcComSellador(prodAgua, prodHielo, tarifaAplicada, parsed.data.botellonesLlenados)
          // #630 F4B-2: equipo del turno. El total de pacas del sellador es el tope; los botellones no se reparten.
          const equipo = parsed.data.equipo
            ? await validarEquipoTurno(tx, parsed.data.trabajadorId, parsed.data.equipo, { agua: prodAgua, hielo: prodHielo },
              { comAgua: comSell.comAgua, comHielo: comSell.comHielo })
            : null

          const embarquesHoy = await tx.embarque.findMany({
            where: {
              fecha: { gte: startOfDay, lt: endOfDay },
              estado: 'CERRADO',
            },
            select: {
              pacasAgua: true,
              pacasHielo: true,
              devueltasAgua: true,
              devueltasHielo: true,
              rotasAgua: true,
              rotasHielo: true,
              trabajador: {
                select: {
                  comRepartAgua: true,
                  comRepartHielo: true,
                  usaMoto: true,
                },
              },
            },
          })

          let comRepartAgua = 0
          let comRepartHielo = 0
          for (const e of embarquesHoy) {
            if (!e.trabajador.usaMoto) continue
            const entregasAgua = Math.max(0, e.pacasAgua - e.devueltasAgua - e.rotasAgua)
            const entregasHielo = Math.max(0, e.pacasHielo - e.devueltasHielo - e.rotasHielo)
            comRepartAgua += entregasAgua * Number(e.trabajador.comRepartAgua)
            comRepartHielo += entregasHielo * Number(e.trabajador.comRepartHielo)
          }
          const comRepartTotal = comRepartAgua + comRepartHielo

          const produccion = await tx.produccion.create({
            data: {
              fecha: fechaProduccion,
              turno: parsed.data.turno,
              trabajadorId: parsed.data.trabajadorId,
              createdById: userId, // FIX 1.4
              comSellTotal: comSell.total,
              comRepartTotal: comRepartTotal,
              obs: obsTrim || null,
              conteoFinalAlcance: parsed.data.conteoFinalAlcance ?? null,
              formaPago: equipo ? equipo.formaPago : null,
              offlineId: parsed.data.offlineId ?? null, // Bloque 5
              ...(equipo && equipo.filas.length > 0 ? { participantes: { create: equipo.filas } } : {}),
              // Bloque 2: crear 2 ProduccionItem (PACA_AGUA, PACA_HIELO)
              items: {
                create: [
                  {
                    producto: 'PACA_AGUA',
                    conteoA: itemAgua.conteoA,
                    conteoB: itemAgua.conteoB,
                    producido: prodAgua,
                    stockIni: cuadre.stockIniAgua,
                    ventas: ventasTx.aguaVendida,
                    stockFinEsperado: cuadre.stockFinEsperadoAgua,
                    stockFinFisico: itemAgua.stockFinFisico,
                    conteoFinalAt: itemAgua.stockFinFisico == null ? null : conteoAt,
                    fotoBodega: { ...foto.porProducto('PACA_AGUA') },
                    diferencia: cuadre.diferenciaAgua,
                    filtradas: itemAgua.filtradas,
                    rotas: itemAgua.rotas,
                    consumoInterno: itemAgua.consumoInterno,
                    comSellador: comSell.comAgua,
                  },
                  {
                    producto: 'PACA_HIELO',
                    conteoA: itemHielo.conteoA,
                    conteoB: itemHielo.conteoB,
                    producido: prodHielo,
                    stockIni: cuadre.stockIniHielo,
                    ventas: ventasTx.hieloVendido,
                    stockFinEsperado: cuadre.stockFinEsperadoHielo,
                    stockFinFisico: itemHielo.stockFinFisico,
                    conteoFinalAt: itemHielo.stockFinFisico == null ? null : conteoAt,
                    fotoBodega: { ...foto.porProducto('PACA_HIELO') },
                    diferencia: cuadre.diferenciaHielo,
                    filtradas: itemHielo.filtradas,
                    rotas: itemHielo.rotas,
                    consumoInterno: itemHielo.consumoInterno,
                    comSellador: comSell.comHielo,
                  },
                  // #645: botellones llenados (los vendidos del día quedan como referencia; sin ciclo de stock).
                  { ...cuadre.itemBot, comSellador: comSell.comBotellon,
                    conteoFinalAt: parsed.data.stockFinBotellones === undefined ? null : conteoAt,
                    fotoBodega: { ...foto.porProducto('BOTELLON') } },
                ],
              },
            },
            include: { trabajador: true, items: true, participantes: true },
          })

          // Auditoría de creación ATÓMICA: si falla Historial, Prisma revierte
          // tanto Produccion como sus items y la API no afirma éxito.
          await logAudit({
            entidad: 'Produccion',
            registroId: produccion.id,
            accion: 'CREATE',
            datos: {
              _idempotencyHash: huellaEntrada,
              fecha: produccion.fecha,
              turno: produccion.turno,
              prodAgua,
              prodHielo,
              diferenciaAgua: produccion.items.find(i => i.producto === 'PACA_AGUA')?.diferencia,
              diferenciaHielo: produccion.items.find(i => i.producto === 'PACA_HIELO')?.diferencia,
              obs: produccion.obs,
              items: produccion.items.map(i => ({
                producto: i.producto,
                producido: i.producido,
                stockFinFisico: i.stockFinFisico,
                diferencia: i.diferencia,
              })),
              ...(equipo ? { equipo: { formaPago: equipo.formaPago, participantes: equipo.filas } } : {}),
            },
            usuarioId: userId,
            ip,
            userAgent,
          }, tx)

          // Bump version alongside production and Historial; a stale
          // Serializable Cierre must retry rather than seal old numbers.
          await marcarVersionProduccionCierre(tx, fechaProduccion)
          return { deduped: false as const, produccion, tarifaComision: resumenTarifa(tarifaAplicada) }
        },
        {
          // ReadCommitted es suficiente: el advisory lock serializa.
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5000,
          timeout: 15000,
        },
      )

      if (deduped) {
        addApiBreadcrumb('produccion.POST dedup hit', { offlineId: parsed.data.offlineId })
        return apiSuccess({ produccion, deduped: true }, 200)
      }

      publishRealtimeEvent('produccion.created', produccion.id).catch(() => {})

      return apiSuccess({ produccion, tarifaComision }, 201)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))

      // P2034 = write conflict, retry
      if (lastError.message.includes('P2034')) {
        if (attempt < MAX_RETRIES - 1) continue
      }

      if (lastError.message === 'OFFLINE_ID_CONFLICTO') {
        return apiError('Este identificador de reintento ya corresponde a una producción con datos diferentes', 409, { code: 'OFFLINE_ID_CONFLICTO' })
      }
      if (lastError.message === 'FECHA_FUTURA') {
        return apiError('No se puede registrar producción de un día que no ha llegado', 422, { code: 'FECHA_FUTURA' })
      }
      if (lastError.message === 'FECHA_MUY_ANTIGUA') {
        return apiError(`Solo se registra producción de hoy y de los ${DIAS_MAX_PRODUCCION_ATRASADA} días anteriores`, 422, { code: 'FECHA_MUY_ANTIGUA' })
      }
      if (lastError.message === 'DIA_CERRADO') {
        return apiError('Ese día ya está cerrado: no se puede registrar producción', 409, { code: 'DIA_CERRADO' })
      }
      if (lastError.message === 'PRODUCCION_DUPLICADA') {
        return apiError(
          `Ya existe producción registrada para este trabajador en el turno ${parsed.data.turno} de ese día`,
          409,
        )
      }
      if (lastError.message === 'JORNADA_CON_OTRO_TURNO') {
        return apiError('Ese sellador ya tiene producción ese día con otro tipo de turno: la jornada completa no se combina con mañana, tarde o noche', 409, { code: 'JORNADA_CON_OTRO_TURNO' })
      }
      if (lastError.message.startsWith('BODEGA_PRODUCCION_INCIERTA:')) {
        const fecha=lastError.message.split(':')[1]
        return apiError(mensajeProduccionSinVerificar(fecha),409,{code:'BODEGA_PRODUCCION_INCIERTA',impacto:{fecha}})
      }
      if (lastError.message === 'BODEGA_SIN_EVIDENCIA') return apiError('Hay una carga de embarque sin verificar. Revisa la carga o registra la producción sin conteo final.', 409, { code: 'BODEGA_SIN_EVIDENCIA' })
      if (lastError.message === 'BODEGA_CAMBIO_CONCURRENTE') {
        return apiError('Cambió el inventario de bodega. Revisa el conteo con las cifras actualizadas antes de guardar.', 409, { code: 'BODEGA_CAMBIO_CONCURRENTE' })
      }
      if (lastError.message === 'OBS_REQUERIDA') {
        return apiError('Si hay diferencia de stock debés explicar la causa en observaciones', 400)
      }
      if (lastError.message === 'TRABAJADOR_NO_ENCONTRADO') {
        return apiError('Trabajador no encontrado', 400)
      }
      if (lastError instanceof TarifaNoInterpretableError) {
        return apiError('No se pudo calcular la comisión: la tarifa vigente de ese día no se pudo leer. No se guardó nada.', 422, { code: 'TARIFA_NO_INTERPRETABLE' })
      }
      if (lastError.message === 'TRABAJADOR_NO_SELLADOR') {
        return apiError('El trabajador seleccionado no tiene rol de SELLADOR', 400)
      }
      if (lastError instanceof EquipoProduccionError) {
        return apiError(lastError.message, 422, { code: lastError.codigo, ...(lastError.datos ? { impacto: lastError.datos } : {}) })
      }

      // P2002 = unique constraint
      if (
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        return apiError(
          'Ya existe producción registrada para este trabajador y turno hoy',
          409,
        )
      }

      break
    }
  }

  // FIX 1.1 fallback: si llegamos aquí tras retries y existe un duplicado,
  // es una race condition. Devolvemos 409 en vez de 500.
  try {
    const dup = await prisma.produccion.findFirst({
      where: {
        trabajadorId: parsed.data.trabajadorId,
        fecha: { gte: startOfDay, lt: endOfDay },
        turno: parsed.data.turno,
      },
    })
    if (dup) {
      return apiError(
        `Ya existe producción registrada para este trabajador en el turno ${parsed.data.turno} de ese día`,
        409,
      )
    }
  } catch {
    // ignore - fall through to 500
  }

  logger.error(
    { err: lastError?.message || 'Unknown' },
    'Error creating produccion after retries:',
  )
  // Capturar a Sentry con contexto de producción
  captureApiError(lastError ?? new Error('Unknown produccion POST error'), {
    endpoint: 'produccion.POST',
    rol: userRol,
    userId: userId ?? undefined,
    extra: { turno: parsed.data.turno, attempt: MAX_RETRIES },
  })
  return apiError('Error al registrar la producción', 500)
}
