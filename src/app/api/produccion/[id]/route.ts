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

import { diferenciaFisica } from '@/lib/produccion-conteo'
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
import { esperadoEnBodega, huellaBodega, interpretarFotoBodega, leerFotoBodega, exigirFotoBodegaCierta, mensajeProduccionSinVerificar } from '@/lib/produccion-bodega'
import { ajustesInventarioEntre } from '@/lib/ajustes-inventario'
import { resolverTarifaProduccion, resumenTarifa, TarifaNoInterpretableError, type ResumenTarifaProduccion } from '@/lib/produccion-tarifa'
import { startOfDayInBogota, todayInBogota, dayInBogota } from '@/lib/date-helpers'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import { captureApiError, addApiBreadcrumb } from '@/lib/sentry-helpers'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { marcarVersionProduccionCierre } from '@/lib/produccion-cierre-version'
import { formaPagoEfectiva } from '@/lib/equipo-produccion'
import { EquipoProduccionError, mismoEquipo, pagoProduccionYaRegistrado, recalcularFilas, validarEquipoTurno } from '@/lib/equipo-produccion-db'
// #740: inicial vigente del día y su contrato de revisión.
import { resolverStockInicial } from '@/lib/stock-inicial'
import { netoPrevioDelDia } from '@/lib/produccion-previas'
import { exigirStockInicialVigente, StockInicialCambioError } from '@/lib/stock-inicial-contrato'

/** #630 F4A: el registro cambió desde la versión que la pantalla tenía abierta. */
class ProduccionConcurrenteError extends Error {
  constructor(readonly actualizadoEn: Date, readonly producido: { agua: number; hielo: number }) {
    super('PRODUCCION_CONCURRENTE')
  }
}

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

    let tarifaResumen: ResumenTarifaProduccion | null = null
    const updated = await prisma.$transaction(
      async (tx) => {
        // Advisory lock para serializar vs POSTs concurrentes.
        // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:produccion` en lugar
        // del entero fijo 8 (que colisionaba con NC).
        // Orden común entre POST, PUT y Cierre: CIERRE:fecha → SECUENCIA.
        await acquireAdvisoryLockTx(tx, 'CIERRE', fechaLock.toISOString())
        await acquireAdvisoryLockTx(tx, 'SECUENCIA', 'produccion')

        // 1. Cargar Produccion existente con items
        const existing = await tx.produccion.findUnique({
          where: { id },
          include: { items: true, participantes: true },
        })
        if (!existing) {
          throw new Error('PRODUCCION_NO_ENCONTRADA')
        }
        if (existing.fecha.getTime() !== fechaLock.getTime()) {
          throw new Error('PRODUCCION_FECHA_CAMBIO_CONCURRENTE')
        }
        // #630 F4A: precondición optimista, bajo lock. Se compara el instante (no el texto) para tolerar formatos ISO.
        if (parsed.data.expectedUpdatedAt !== undefined
          && new Date(parsed.data.expectedUpdatedAt).getTime() !== existing.updatedAt.getTime()) {
          throw new ProduccionConcurrenteError(existing.updatedAt, {
            agua: existing.items.find(i => i.producto === 'PACA_AGUA')?.producido ?? 0,
            hielo: existing.items.find(i => i.producto === 'PACA_HIELO')?.producido ?? 0,
          })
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
        // El inicial de un registro = ancla del último cierre confirmado anterior + neto producido ese día por los
        // registros ANTERIORES a este (mismo criterio que el alta, que solo ve los ya existentes). Los posteriores no
        // cuentan: sumarlos hacía que editar el primer turno del día pidiera una revisión falsa.
        const anclaDia = await resolverStockInicial(tx, startOfDayInBogota(diaProduccion))
        const previasDelDia = await tx.produccion.findMany({
          where: {
            fecha: { gte: startOfDayInBogota(diaProduccion), lt: new Date(startOfDayInBogota(diaProduccion).getTime() + 86_400_000) },
            id: { not: id },
            OR: [
              { createdAt: { lt: existing.createdAt } },
              { createdAt: existing.createdAt, id: { lt: id } },
            ],
          },
          select: { items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true } } },
        })
        const inicialVigente = {
          stockIniAgua: anclaDia.stockIniAgua + netoPrevioDelDia(previasDelDia, 'PACA_AGUA'),
          stockIniHielo: anclaDia.stockIniHielo + netoPrevioDelDia(previasDelDia, 'PACA_HIELO'),
          stockIniBotellon: anclaDia.stockIniBotellon + netoPrevioDelDia(previasDelDia, 'BOTELLON'),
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
            // #630 F4A: `producido` es el conteo único; A/B solo llegan de clientes anteriores.
            if (upd.producido !== undefined) { target.conteoA = upd.producido; target.conteoB = upd.producido }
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
        // #1029 HU-03-B: la foto de ventas es la del momento del conteo final. Solo un conteo nuevo (otro número, o
        // contar donde no había) la renueva junto con su hora; corregir producido o pérdidas ya no la mueve.
        const fotoActual = await leerFotoBodega(tx, startOfDayInBogota(diaProduccion), new Date(), anclaDia.incertidumbreFisica,anclaDia.incertidumbreProduccion)
        const ahoraConteo = fotoActual.corte
        const recontado = (producto: string, nuevo: number | null) => {
          const antes = existing.items.find((i) => i.producto === producto)
          return !antes || (antes.stockFinFisico ?? null) !== nuevo
        }
        for (const [it, vendidoAhora] of [[itemAgua, ventas.aguaVendida], [itemHielo, ventas.hieloVendido]] as const) {
          if (recontado(it.producto, it.stockFinFisico ?? null)) {
            it.ventas = vendidoAhora
            it.fotoBodega = { ...fotoActual.porProducto(it.producto === 'PACA_AGUA' ? 'PACA_AGUA' : 'PACA_HIELO') }
            it.conteoFinalAt = it.stockFinFisico == null ? null : ahoraConteo
          }
        }
        // #1029 HU-03-B: los ajustes de revisión del día suman al esperado (no al inicial).
        const ajustesDia = await ajustesInventarioEntre(tx, { desde: startOfDayInBogota(diaProduccion), hasta: new Date(startOfDayInBogota(diaProduccion).getTime() + 86_400_000) })
        const fotoAgua = interpretarFotoBodega(itemAgua.fotoBodega)
        const fotoHielo = interpretarFotoBodega(itemHielo.fotoBodega)
        // Legado sin foto: no reconstruir ni cambiar su semántica sin un conteo nuevo.
        itemAgua.stockFinEsperado = fotoAgua ? esperadoEnBodega(stockIniAgua, prodAgua, fotoAgua)
          : stockIniAgua + ajustesDia.PACA_AGUA + prodAgua - itemAgua.ventas
        itemHielo.stockFinEsperado = fotoHielo ? esperadoEnBodega(stockIniHielo, prodHielo, fotoHielo)
          : stockIniHielo + ajustesDia.PACA_HIELO + prodHielo - itemHielo.ventas
        const perdidasAgua = itemAgua.rotas + itemAgua.filtradas + itemAgua.consumoInterno
        const perdidasHielo = itemHielo.rotas + itemHielo.filtradas + itemHielo.consumoInterno
        itemAgua.diferencia = diferenciaFisica(itemAgua.stockFinEsperado, itemAgua.stockFinFisico, perdidasAgua)
        itemHielo.diferencia = diferenciaFisica(itemHielo.stockFinEsperado, itemHielo.stockFinFisico, perdidasHielo)

        // #618: inventario de botellones llenos (sin pérdidas): Inicial + Llenados − Vendidos = Esperado vs conteo final.
        // #645: los llenados se digitan; sin dato nuevo se conserva lo registrado.
        const itemBot = updatedItems.find(i => i.producto === 'BOTELLON')
        const llenados = parsed.data.botellonesLlenados ?? itemBot?.producido ?? 0
        // #740: el inicial de botellones también sale del vigente, no del snapshot.
        const stockIniBot = inicialVigente.stockIniBotellon
        // #1029 HU-03-B: misma regla que agua y hielo: solo un conteo nuevo renueva la foto de ventas y su hora.
        const recontadoBot = !itemBot || (parsed.data.stockFinBotellones !== undefined && parsed.data.stockFinBotellones !== itemBot.stockFinFisico)
        exigirFotoBodegaCierta([
          ...(itemAgua.stockFinFisico!=null&&recontado('PACA_AGUA',itemAgua.stockFinFisico)?[fotoActual.porProducto('PACA_AGUA')]:[]),
          ...(itemHielo.stockFinFisico!=null&&recontado('PACA_HIELO',itemHielo.stockFinFisico)?[fotoActual.porProducto('PACA_HIELO')]:[]),
          ...(parsed.data.stockFinBotellones!==undefined&&recontadoBot?[fotoActual.porProducto('BOTELLON')]:[]),
        ])
        const precondicion = parsed.data.huellaBodegaEsperada
        if (precondicion) {
          const cambios = [
            ['agua', itemAgua.stockFinFisico != null && recontado('PACA_AGUA', itemAgua.stockFinFisico), huellaBodega(stockIniAgua, fotoActual.porProducto('PACA_AGUA'))],
            ['hielo', itemHielo.stockFinFisico != null && recontado('PACA_HIELO', itemHielo.stockFinFisico), huellaBodega(stockIniHielo, fotoActual.porProducto('PACA_HIELO'))],
            ['botellon', parsed.data.stockFinBotellones !== undefined && recontadoBot, huellaBodega(stockIniBot, fotoActual.porProducto('BOTELLON'))],
          ] as const
          if (cambios.some(([p, cambia, vigente]) => cambia && precondicion[p] !== vigente)) throw new Error('BODEGA_CAMBIO_CONCURRENTE')
        }
        const vendidoBot = recontadoBot ? ventas.botellonVendido : itemBot?.ventas ?? ventas.botellonVendido
        const fotoBot = recontadoBot ? fotoActual.porProducto('BOTELLON') : interpretarFotoBodega(itemBot?.fotoBodega ?? null)
        const esperadoBot = fotoBot ? esperadoEnBodega(stockIniBot, llenados, fotoBot)
          : stockIniBot + ajustesDia.BOTELLON + llenados - vendidoBot
        const finBot = fotoBot && !recontadoBot && itemBot?.conteoFinalAt == null ? esperadoBot : parsed.data.stockFinBotellones ?? itemBot?.stockFinFisico ?? esperadoBot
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
        const trabajador = await tx.trabajador.findUnique({
          where: { id: existing.trabajadorId },
          select: { comPacaAgua: true, comPacaHielo: true, comBotellon: true },
        })
        if (!trabajador) {
          throw new Error('TRABAJADOR_NO_ENCONTRADO')
        }
        // #630 F4B-1: tarifa vigente en la fecha del registro (ledger): una corrección no reprecia con la tarifa de hoy.
        const tarifaAplicada = await resolverTarifaProduccion(tx, existing.trabajadorId, diaProduccion, {
          comPacaAgua: Number(trabajador.comPacaAgua), comPacaHielo: Number(trabajador.comPacaHielo), comBotellon: Number(trabajador.comBotellon),
        })
        tarifaResumen = resumenTarifa(tarifaAplicada)
        const comSell = calcComSellador(prodAgua, prodHielo, tarifaAplicada, llenados)

        // #630 F4B-2: equipo del turno. Con equipo nuevo se valida y se reemplaza; sin él, si las pacas cambiaron, se
        // recalcula lo de cada ayudante con sus mismos montos por paca. En ambos casos la suma no puede pasar del total.
        const pacas = { agua: prodAgua, hielo: prodHielo }
        const comPacas = { comAgua: comSell.comAgua, comHielo: comSell.comHielo }
        const formaActual = formaPagoEfectiva(existing.formaPago)
        const filasActuales = existing.participantes.map((x) => ({
          trabajadorId: x.trabajadorId, empaco: x.empaco, entubo: x.entubo,
          montoPacaAgua: Number(x.montoPacaAgua), montoPacaHielo: Number(x.montoPacaHielo),
          extraPacaAgua: Number(x.extraPacaAgua), extraPacaHielo: Number(x.extraPacaHielo),
        }))
        let equipoNuevo: Awaited<ReturnType<typeof validarEquipoTurno>> | null = null
        if (parsed.data.equipo) {
          equipoNuevo = await validarEquipoTurno(tx, existing.trabajadorId, parsed.data.equipo, pacas, comPacas)
          if (!mismoEquipo({ formaPago: formaActual, filas: filasActuales }, equipoNuevo)) {
            const yaCobro = await pagoProduccionYaRegistrado(tx, [
              existing.trabajadorId, ...filasActuales.map((f) => f.trabajadorId), ...equipoNuevo.filas.map((f) => f.trabajadorId),
            ], existing.fecha)
            if (yaCobro) {
              throw new EquipoProduccionError('PAGO_YA_REGISTRADO', `A ${yaCobro} ya se le pagó la comisión de ese día. Primero hay que revisar ese pago en Nómina.`)
            }
          } else {
            equipoNuevo = null
          }
        }
        const recalculo = !equipoNuevo && filasActuales.length > 0 ? recalcularFilas(formaActual, filasActuales, pacas, comPacas) : null
        if (recalculo && recalculo.excesoCentavos > 0) {
          throw new EquipoProduccionError('REPARTO_SUPERA_TOTAL', 'Con estas pacas, lo que se les paga a los ayudantes pasa del total del equipo. Ajusta los montos del equipo.', {
            total: recalculo.topeCentavos / 100, suma: recalculo.sumaCentavos / 100, exceso: recalculo.excesoCentavos / 100,
          })
        }
        // Los updates a Prisma.Decimal se hacen via Prisma.Decimal wrapper
        itemAgua.comSellador = new Prisma.Decimal(comSell.comAgua)
        itemHielo.comSellador = new Prisma.Decimal(comSell.comHielo)
        if (itemBot) {
          itemBot.conteoA = llenados
          itemBot.conteoB = llenados
          itemBot.producido = llenados
          itemBot.ventas = vendidoBot
          if (recontadoBot) {
            itemBot.conteoFinalAt = parsed.data.stockFinBotellones === undefined ? null : ahoraConteo
            itemBot.fotoBodega = { ...fotoActual.porProducto('BOTELLON') }
          }
          itemBot.stockFinEsperado = esperadoBot
          itemBot.stockFinFisico = finBot
          itemBot.diferencia = diferenciaBot
          itemBot.comSellador = new Prisma.Decimal(comSell.comBotellon)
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
            conteoFinalAt: it.conteoFinalAt,
            fotoBodega: it.fotoBodega === null ? Prisma.DbNull : it.fotoBodega,
          },
        }))

        const result = await tx.produccion.update({
          where: { id },
          data: {
            obs: obsFinal,
            // #630 F4A: omitido = no tocar; null = borrar.
            ...(parsed.data.conteoFinalAlcance !== undefined ? { conteoFinalAlcance: parsed.data.conteoFinalAlcance } : {}),
            comSellTotal: comSell.total,
            ...(equipoNuevo ? {
              formaPago: equipoNuevo.formaPago,
              participantes: { deleteMany: {}, ...(equipoNuevo.filas.length > 0 ? { create: equipoNuevo.filas } : {}) },
            } : {}),
            ...(recalculo ? {
              participantes: { update: recalculo.filas.map((f) => ({
                where: { produccionId_trabajadorId: { produccionId: id, trabajadorId: f.trabajadorId } }, data: { comision: f.comision },
              })) },
            } : {}),
            // Updates anidados de items
            items: {
              update: itemUpdates,
              ...(itemBot ? {} : { create: [{ ...itemBotellon(llenados, comSell.comBotellon, ventas.botellonVendido, { stockIni: stockIniBot, stockFinFisico: finBot }),
                stockFinEsperado: esperadoBot, diferencia: diferenciaBot, fotoBodega: { ...fotoActual.porProducto('BOTELLON') },
                conteoFinalAt: parsed.data.stockFinBotellones === undefined ? null : ahoraConteo }] }),
            },
          },
          include: { items: true, trabajador: true, participantes: true },
        })

        // Audit log con before/after diff
        const after = JSON.parse(JSON.stringify(result))
        const changedFields: string[] = []
        // Detectar campos cambiados a nivel Produccion
        for (const k of Object.keys(after)) {
          if (k === 'items' || k === 'trabajador' || k === 'createdBy' || k === 'participantes') continue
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

        // #630 F4B-2: el equipo (quién y cuánto) también queda en el diff.
        const resumenEquipo = (lista: { trabajadorId: string; empaco: boolean; entubo: boolean; montoPacaAgua: unknown; montoPacaHielo: unknown; extraPacaAgua: unknown; extraPacaHielo: unknown; comision: unknown }[]) =>
          JSON.stringify([...lista].sort((a, b) => a.trabajadorId.localeCompare(b.trabajadorId)).map((x) => [x.trabajadorId, x.empaco, x.entubo,
            String(x.montoPacaAgua), String(x.montoPacaHielo), String(x.extraPacaAgua), String(x.extraPacaHielo), String(x.comision)]))
        if (resumenEquipo(before.participantes) !== resumenEquipo(after.participantes)) changedFields.push('participantes')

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

    return apiSuccess({ produccion: updated, tarifaComision: tarifaResumen })
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    captureApiError(err, {
      endpoint: 'produccion.[id].PUT',
      rol: userRol,
      userId: userId ?? undefined,
      extra: { id, hasItems: !!parsed.data.items },
    })

    if (error instanceof TarifaNoInterpretableError) {
      return apiError('No se pudo recalcular la comisión: la tarifa vigente de ese día no se pudo leer. No se guardó nada.', 422, { code: 'TARIFA_NO_INTERPRETABLE' })
    }
    if (err.message.startsWith('BODEGA_PRODUCCION_INCIERTA:')) {
      const fecha=err.message.split(':')[1]
      return apiError(mensajeProduccionSinVerificar(fecha),409,{code:'BODEGA_PRODUCCION_INCIERTA',impacto:{fecha}})
    }
    if (err.message === 'BODEGA_SIN_EVIDENCIA') return apiError('Hay una carga de embarque sin verificar. Revisa la carga antes de cambiar el conteo.', 409, { code: 'BODEGA_SIN_EVIDENCIA' })
    if (err.message === 'BODEGA_CAMBIO_CONCURRENTE') return apiError('Cambió el inventario de bodega. Revisa el conteo con las cifras actualizadas antes de guardar.', 409, { code: 'BODEGA_CAMBIO_CONCURRENTE' })
    if (err.message === 'PRODUCCION_NO_ENCONTRADA') {
      return apiError('Producción no encontrada', 404)
    }
    if (error instanceof ProduccionConcurrenteError) {
      return apiError(
        'Otra persona modificó este registro mientras lo editabas. Recarga para ver la versión actual antes de guardar.',
        409,
        { code: 'PRODUCCION_CONCURRENTE', impacto: { actualizadoEn: error.actualizadoEn.toISOString(), producidoAgua: error.producido.agua, producidoHielo: error.producido.hielo } },
      )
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
    if (error instanceof EquipoProduccionError) {
      return apiError(error.message, error.codigo === 'PAGO_YA_REGISTRADO' ? 409 : 422, { code: error.codigo, ...(error.datos ? { impacto: error.datos } : {}) })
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
