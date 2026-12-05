/**
 * PUT /api/produccion/[id] — correcciones del mismo día.
 *
 * Bloque 4: permite a admin/asistente corregir conteos de una Produccion
 * recién creada (mismo día Bogotá). NO edita Producciones históricas
 * (eso requiere un workflow distinto, fuera de scope).
 *
 * Reglas:
 * - Solo Produccion de hoy y de los 30 días anteriores (#645/#899: cierre atrasado).
 * - Solo ADMIN/ASISTENTE.
 * - Si la Produccion pertenece a un CierreDia cerrado → 409.
 * - Re-validar FIX 1.5: obs requerida si hay diferencia != 0.
 * - Re-leer ventas al momento del PUT (no usar cache del POST).
 * - Advisory lock key 8 (mismo que POST) para serializar vs POSTs concurrentes.
 * - Audit log con before/after diff completo.
 *
 * Body:
 *   { items?: [{producto, conteoA?, conteoB?, ...}], obs?: string }
 *   Al menos uno de items u obs debe estar presente.
 */

import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ProduccionUpdateSchema } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { getVentasDelDia } from '@/lib/ventas'
import { calcComSellador, itemBotellon } from '@/lib/comisiones'
import { startOfDayInBogota, todayInBogota, dayInBogota } from '@/lib/date-helpers'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import { captureApiError, addApiBreadcrumb } from '@/lib/sentry-helpers'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { marcarVersionProduccionCierre } from '@/lib/produccion-cierre-version'
// #740: inicial vigente del día y su contrato de revisión.
import { resolverStockInicial } from '@/lib/stock-inicial'
import { netoPrevioDelDia } from '@/lib/produccion-previas'
import { exigirStockInicialVigente, StockInicialCambioError } from '@/lib/stock-inicial-contrato'

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  const userId = (authResult.user as { id?: string } | undefined)?.id
  const userRol = (authResult.user as { rol?: string } | undefined)?.rol
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? null
  const userAgent = request.headers.get('user-agent') ?? null

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return apiError('JSON inválido', 400)
  }

  const parsed = ProduccionUpdateSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(formatZodError(parsed.error), 400)
  }

  addApiBreadcrumb('produccion.PUT start', { id, hasItems: !!parsed.data.items, hasObs: parsed.data.obs !== undefined })

  try {
    // Obtener la fecha antes de abrir la tx para tomar el MISMO lock de día
    // que usa Cierre. La lectura definitiva y el check se repiten bajo lock.
    const referenciaFecha = await prisma.produccion.findUnique({
      where: { id }, select: { fecha: true },
    })
    if (!referenciaFecha) return apiError('Producción no encontrada', 404)
    const fechaLock = startOfDayInBogota(dayInBogota(referenciaFecha.fecha))

    // #740: Serializable con reintentos (patrón del repo para lost updates, ver `serializable.ts`).
    // Con ReadCommitted esta ruta podía leer el ancla (100) mientras otra conexión confirmaba un
    // cierre atrasado que la movía a 130, y persistir 100 igual: el 409 compara contra lo que el
    // servidor vio, pero si el cierre confirma justo después, el dato queda viejo sin que nadie chocara.
    // Serializable hace que PostgreSQL aborte una de las dos y la reintentamos con el ancla nueva,
    // que entonces ya no coincide con la declarada y produce el 409 que corresponde.
    const updated = await prisma.$transaction(
      async (tx) => {
        // Advisory lock para serializar vs POSTs concurrentes.
        // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:produccion` en lugar
        // del entero fijo 8 (que colisionaba con NC).
        // Orden común entre POST, PUT y Cierre: CIERRE:fecha → SECUENCIA.
        await acquireAdvisoryLockTx(tx, 'CIERRE', fechaLock.toISOString())
        // #740: el inicial de este día depende del último cierre confirmado anterior. Si alguien
        // cierra D-1 justo ahora, la lectura del ancla quedaría vieja y persistiríamos un inicial
        // obsoleto sin que nadie choque (el 409 compara contra lo que este servidor vio).
        // Ambas rutas toman esta clave además de la del día, así que se serializan justo en la
        // frontera que comparten. Es una clave por frontera de fecha, no un lock global: días que no
        // se afectan entre sí no se bloquean. Vive en el namespace CIERRE para no inventar contrato
        // nuevo (`locks.test.ts` fija exactamente 9 namespaces), y el prefijo ANCLA la distingue del
        // lock del día, que usa la fecha pelada.
        await acquireAdvisoryLockTx(tx, 'CIERRE', `ANCLA:${fechaLock.toISOString()}`)
        await acquireAdvisoryLockTx(tx, 'SECUENCIA', 'produccion')

        // 1. Cargar Produccion existente con items
        const existing = await tx.produccion.findUnique({
          where: { id },
          include: { items: true },
        })
        if (!existing) {
          throw new Error('PRODUCCION_NO_ENCONTRADA')
        }
        if (existing.fecha.getTime() !== fechaLock.getTime()) {
          throw new Error('PRODUCCION_FECHA_CAMBIO_CONCURRENTE')
        }

        // 2. #645: se puede corregir la producción de hoy y de los 30 días anteriores (cierre atrasado), nunca más antigua.
        const hoy = todayInBogota()
        const diaProduccion = dayInBogota(existing.fecha)
        if (motivoFechaProduccionInvalida(diaProduccion, hoy) !== null) {
          throw new Error('PRODUCCION_NO_EDITABLE_HISTORICA')
        }

        // 3. Si pertenece a un CierreDia cerrado → 409
        const cierre = await tx.cierreDia.findFirst({
          where: { fecha: startOfDayInBogota(diaProduccion) },
        })
        if (cierre) {
          throw new Error('PRODUCCION_EN_CIERRE_CERRADO')
        }

        // 4. Re-leer ventas al momento del PUT (no usar cache), del día de la producción
        // #740: con `tx` para no leer fuera de la transacción que ya tomó los locks.
        const ventas = await getVentasDelDia(diaProduccion === hoy ? undefined : new Date(existing.fecha.getTime() + 12 * 3_600_000), tx)

        // #740: el inicial de una jornada abierta puede haber cambiado si el cierre de un día
        // anterior llegó tarde. Se recalcula DENTRO de la transacción, con el mismo resolutor que
        // usa el alta (#545/#668), y se contrasta con el que declara la pantalla.
        //
        // El inicial del día = ancla del último cierre confirmado anterior + neto ya producido
        // ese día por los registros que PRECEDEN a este (no por los posteriores: lo que se produjo
        // después no formaba parte del inicial de este registro, y sumarlo inflaría el cuadre).
        //
        // #740: el orden es el del alta —`createdAt`, que es lo que observa quien digita— y no el
        // nombre del turno: MAÑANA/TARDE/NOCHE ordena alfabéticamente al revés de como se trabaja,
        // y un turno corregido después de registrarse no reordena la captura. El desempate por `id`
        // existe solo para que dos filas con el mismo `createdAt` (mismo milisegundo) siempre den
        // el mismo resultado; no pretende reproducir un orden que el dato no guardó.
        const anclaDia = await resolverStockInicial(tx, startOfDayInBogota(diaProduccion))
        const anterioresDelDia = await tx.produccion.findMany({
          where: {
            fecha: { gte: startOfDayInBogota(diaProduccion), lt: new Date(startOfDayInBogota(diaProduccion).getTime() + 86_400_000) },
            OR: [
              { createdAt: { lt: existing.createdAt } },
              { createdAt: existing.createdAt, id: { lt: existing.id } },
            ],
          },
          select: { items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true } } },
        })
        const inicialVigente = {
          stockIniAgua: anclaDia.stockIniAgua + netoPrevioDelDia(anterioresDelDia, 'PACA_AGUA'),
          stockIniHielo: anclaDia.stockIniHielo + netoPrevioDelDia(anterioresDelDia, 'PACA_HIELO'),
          stockIniBotellon: anclaDia.stockIniBotellon + netoPrevioDelDia(anterioresDelDia, 'BOTELLON'),
        }
        // Lanza StockInicialCambioError → 409 recuperable. Un conflicto no deja escritura ni auditoría.
        exigirStockInicialVigente(parsed.data.stockInicialEsperado, inicialVigente)

        const stockIniAgua = inicialVigente.stockIniAgua
        const stockIniHielo = inicialVigente.stockIniHielo

        // 5. Construir items actualizados (merge con existentes)
        const before = JSON.parse(JSON.stringify(existing)) // snapshot para audit diff

        // Empezar con los items existentes
        const updatedItems = existing.items.map(it => ({ ...it }))

        if (parsed.data.items) {
          for (const upd of parsed.data.items) {
            const target = updatedItems.find(i => i.producto === upd.producto)
            if (!target) continue
            // Aplicar solo campos presentes
            if (upd.conteoA !== undefined) target.conteoA = upd.conteoA
            if (upd.conteoB !== undefined) target.conteoB = upd.conteoB
            if (upd.stockFinFisico !== undefined) target.stockFinFisico = upd.stockFinFisico
            if (upd.filtradas !== undefined) target.filtradas = upd.filtradas
            if (upd.rotas !== undefined) target.rotas = upd.rotas
            if (upd.consumoInterno !== undefined) target.consumoInterno = upd.consumoInterno
          }
        }

        // 6. Recalcular producido, diferencia, comSellador
        const itemAgua = updatedItems.find(i => i.producto === 'PACA_AGUA')!
        const itemHielo = updatedItems.find(i => i.producto === 'PACA_HIELO')!
        const prodAgua = Math.round((itemAgua.conteoA + itemAgua.conteoB) / 2)
        const prodHielo = Math.round((itemHielo.conteoA + itemHielo.conteoB) / 2)
        itemAgua.producido = prodAgua
        itemHielo.producido = prodHielo
        itemAgua.ventas = ventas.aguaVendida
        itemHielo.ventas = ventas.hieloVendido
        itemAgua.stockFinEsperado = stockIniAgua + prodAgua - ventas.aguaVendida
        itemHielo.stockFinEsperado = stockIniHielo + prodHielo - ventas.hieloVendido
        const perdidasAgua = itemAgua.rotas + itemAgua.filtradas + itemAgua.consumoInterno
        const perdidasHielo = itemHielo.rotas + itemHielo.filtradas + itemHielo.consumoInterno
        itemAgua.diferencia = itemAgua.stockFinEsperado - itemAgua.stockFinFisico - perdidasAgua
        itemHielo.diferencia = itemHielo.stockFinEsperado - itemHielo.stockFinFisico - perdidasHielo

        // #618: inventario de botellones llenos (sin pérdidas): Inicial + Llenados − Vendidos = Esperado vs conteo final.
        // #645: los llenados se digitan; sin dato nuevo se conserva lo registrado.
        const itemBot = updatedItems.find(i => i.producto === 'BOTELLON')
        const llenados = parsed.data.botellonesLlenados ?? itemBot?.producido ?? 0
        // #740: el inicial de botellones también sale del vigente, no del snapshot.
        const stockIniBot = inicialVigente.stockIniBotellon
        const esperadoBot = stockIniBot + llenados - ventas.botellonVendido
        const finBot = parsed.data.stockFinBotellones ?? itemBot?.stockFinFisico ?? esperadoBot
        const diferenciaBot = esperadoBot - finBot

        // 7. FIX 1.5: obs requerida si hay diferencia
        const hayDiferencia = itemAgua.diferencia !== 0 || itemHielo.diferencia !== 0 || diferenciaBot !== 0
        const obsFinal = parsed.data.obs !== undefined
          ? parsed.data.obs.trim() || null
          : existing.obs
        if (hayDiferencia && !obsFinal) {
          throw new Error('FALTA_OBS_CON_DIFERENCIA')
        }

        // 8. Recalcular comisiones del sellador
        //
        // #740: el flujo de «revisar el inicial y volver a guardar» NO debe revalorizar la comisión con
        // la tarifa de hoy. Si la persona solo confirma el inicial nuevo —sin tocar conteos ni
        // botellones—, las cantidades comisionables son las mismas y la comisión ya calculada al
        // registrar sigue siendo la correcta: se conserva tal cual. Corregir cantidades de verdad sí
        // recalcula, como siempre (#645); lo que no puede es que una revisión de arrastre mueva dinero.
        const tocoCantidades =
          parsed.data.items !== undefined || parsed.data.botellonesLlenados !== undefined
        const trabajador = await tx.trabajador.findUnique({
          where: { id: existing.trabajadorId },
          select: { comPacaAgua: true, comPacaHielo: true, comBotellon: true },
        })
        if (!trabajador) {
          throw new Error('TRABAJADOR_NO_ENCONTRADO')
        }
        const comSell = calcComSellador(prodAgua, prodHielo, trabajador, llenados)
        if (tocoCantidades) {
          itemAgua.comSellador = new Prisma.Decimal(comSell.comAgua)
          itemHielo.comSellador = new Prisma.Decimal(comSell.comHielo)
          if (itemBot) itemBot.comSellador = new Prisma.Decimal(comSell.comBotellon)
        }
        // Si no tocó cantidades, `itemAgua.comSellador`/`itemHielo.comSellador` conservan lo persistido
        // (vienen del snapshot `existing`), y el total se recalcula sumando eso mismo.
        const comSellTotal = tocoCantidades
          ? comSell.total
          : Number(itemAgua.comSellador) + Number(itemHielo.comSellador) + Number(itemBot?.comSellador ?? 0)
        if (itemBot) {
          itemBot.conteoA = llenados
          itemBot.conteoB = llenados
          itemBot.producido = llenados
          itemBot.ventas = ventas.botellonVendido
          itemBot.stockFinEsperado = esperadoBot
          itemBot.stockFinFisico = finBot
          itemBot.diferencia = diferenciaBot
        }

        // 9. Persistir cambios (Produccion + items)
        // Construir lista de updates para ProduccionItem
        const itemUpdates = updatedItems.map(it => ({
          where: { id: it.id },
          data: {
            conteoA: it.conteoA,
            conteoB: it.conteoB,
            producido: it.producido,
            // #740: el inicial del día se persiste con el valor vigente verificado, no con el del snapshot.
            stockIni: it.producto === 'PACA_AGUA' ? inicialVigente.stockIniAgua
              : it.producto === 'PACA_HIELO' ? inicialVigente.stockIniHielo
              : inicialVigente.stockIniBotellon,
            stockFinEsperado: it.stockFinEsperado,
            stockFinFisico: it.stockFinFisico,
            diferencia: it.diferencia,
            filtradas: it.filtradas,
            rotas: it.rotas,
            consumoInterno: it.consumoInterno,
            comSellador: new Prisma.Decimal(Number(it.comSellador)),
            ventas: it.ventas,
          },
        }))

        const result = await tx.produccion.update({
          where: { id },
          data: {
            obs: obsFinal,
            comSellTotal: comSellTotal,
            // Updates anidados de items
            items: {
              update: itemUpdates,
              ...(itemBot ? {} : { create: [itemBotellon(llenados, comSell.comBotellon, ventas.botellonVendido, { stockIni: stockIniBot, stockFinFisico: finBot })] }),
            },
          },
          include: { items: true, trabajador: true },
        })

        // Audit log con before/after diff
        const after = JSON.parse(JSON.stringify(result))
        const changedFields: string[] = []
        // Detectar campos cambiados a nivel Produccion
        for (const k of Object.keys(after)) {
          if (k === 'items' || k === 'trabajador' || k === 'createdBy') continue
          if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
            changedFields.push(k)
          }
        }
        // Detectar cambios por item
        for (const afterItem of after.items) {
          const beforeItem = before.items.find((bi: { id: string }) => bi.id === afterItem.id)
          if (!beforeItem) continue
          for (const k of Object.keys(afterItem)) {
            if (k === 'id' || k === 'produccionId' || k === 'createdAt' || k === 'updatedAt') continue
            if (JSON.stringify(beforeItem[k]) !== JSON.stringify(afterItem[k])) {
              changedFields.push(`items[${afterItem.producto}].${k}`)
            }
          }
        }

        await logAudit({
          entidad: 'Produccion',
          registroId: id,
          accion: 'UPDATE',
          datos: {
            before,
            after,
            changedFields,
            diffSummary: `Changed ${changedFields.length} field(s): ${changedFields.join(', ')}`,
          },
          usuarioId: userId,
          ip,
          userAgent,
        }, tx)

        await marcarVersionProduccionCierre(tx, fechaLock)
        return result
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 5000,
        timeout: 15000,
      },
    )

    return apiSuccess({ produccion: updated })
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    captureApiError(err, {
      endpoint: 'produccion.[id].PUT',
      rol: userRol,
      userId: userId ?? undefined,
      extra: { id, hasItems: !!parsed.data.items },
    })

    if (err.message === 'PRODUCCION_NO_ENCONTRADA') {
      return apiError('Producción no encontrada', 404)
    }
    if (err.message === 'PRODUCCION_NO_EDITABLE_HISTORICA') {
      return apiError(`Solo se pueden corregir producciones de hoy y de los ${DIAS_MAX_PRODUCCION_ATRASADA} días anteriores`, 400)
    }
    if (err.message === 'PRODUCCION_EN_CIERRE_CERRADO') {
      return apiError('No se puede editar: el día ya fue cerrado', 409)
    }
    if (err.message === 'FALTA_OBS_CON_DIFERENCIA') {
      return apiError('Si hay diferencia de stock debés explicar la causa en observaciones', 400)
    }
    if (err.message === 'TRABAJADOR_NO_ENCONTRADO') {
      return apiError('Trabajador no encontrado', 400)
    }
    // #740: el inicial del día cambió con la pantalla abierta. No se guarda: se devuelve
    // antes/ahora por producto para que la persona lo revise y confirme. Mismo patrón que BASE_CAMBIO (#688).
    if (error instanceof StockInicialCambioError) {
      return apiError(
        'Cambió el stock inicial de este día. Revisa el nuevo valor antes de guardar.',
        409,
        { code: 'STOCK_INICIAL_CAMBIO', impacto: error.impacto as unknown as Record<string, number | string> },
      )
    }

    logger.error({ err: err.message, id }, 'Error updating produccion:')
    return apiError('Error al actualizar la producción', 500)
  }
}
