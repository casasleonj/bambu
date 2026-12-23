import { NextRequest } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES_GESTION_PRODUCCION } from '@/lib/produccion-acceso'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { ROLES_PRODUCCION, comisionaProduccion } from '@/lib/roles-produccion'
import { resolverTarifaProduccion, TarifaNoInterpretableError } from '@/lib/produccion-tarifa'
import { montosSugeridos, type MontoSugerido } from '@/lib/equipo-produccion'

/**
 * #630 F4B-2: equipos de producción. La oficina arma cada equipo (sellador, quiénes lo acompañan y cómo se paga). Aquí NO
 * se fijan montos: el sellador los decide en cada turno; solo se devuelven los del último turno como referencia.
 */

const MiembroSchema = z.object({ trabajadorId: z.string().min(1), empaco: z.boolean(), entubo: z.boolean() }).strict()
  .refine((m) => m.empaco || m.entubo, { message: 'Marca qué hace: empaca, entuba o las dos', path: ['empaco'] })
const EquipoGuardarSchema = z.object({
  selladorId: z.string().min(1),
  formaPago: z.enum(['SELLADOR', 'OFICINA']),
  miembros: z.array(MiembroSchema).max(10),
}).strict().refine((e) => new Set(e.miembros.map((m) => m.trabajadorId)).size === e.miembros.length, { message: 'Hay un miembro repetido', path: ['miembros'] })

type UltimoMonto = MontoSugerido

/**
 * Montos del último turno de este sellador con monto por paca para cada ayudante (solo referencia para sugerir).
 * - `soloOficina`: turnos en que la oficina les pagó. Es lo único que se sugiere en «la oficina paga» (como antes): el reparto
 *   informativo de «el sellador reparte» nunca se vuelve un pago de la oficina sin que alguien lo escriba (QA #1275).
 * - Sin él: cualquier forma de pago, para sugerir el reparto informativo. Un turno guardado sin monto no cuenta.
 */
async function ultimosMontos(selladorId: string, soloOficina: boolean): Promise<Record<string, UltimoMonto>> {
  const filas = await prisma.produccionParticipante.findMany({
    where: soloOficina
      ? { produccion: { trabajadorId: selladorId, formaPago: 'OFICINA' } }
      : { produccion: { trabajadorId: selladorId }, OR: [{ montoPacaAgua: { gt: 0 } }, { montoPacaHielo: { gt: 0 } }] },
    orderBy: [{ produccion: { fecha: 'desc' } }, { createdAt: 'desc' }],
    take: 50,
    select: { trabajadorId: true, montoPacaAgua: true, extraPacaAgua: true, montoPacaHielo: true, extraPacaHielo: true, produccion: { select: { fecha: true } } },
  })
  const out: Record<string, UltimoMonto> = {}
  for (const f of filas) {
    if (out[f.trabajadorId]) continue
    out[f.trabajadorId] = {
      montoPorPaca: Number(f.montoPacaAgua), extraPorPaca: Number(f.extraPacaAgua),
      montoPorPacaHielo: Number(f.montoPacaHielo), extraPorPacaHielo: Number(f.extraPacaHielo),
      fecha: f.produccion.fecha.toISOString(), fuente: 'TURNO',
    }
  }
  return out
}

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // #1306: la asistente registra producción, y el formulario lee el equipo habitual del sellador.
  const roleCheck = await requireRole(ROLES_GESTION_PRODUCCION, authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    const params = new URL(request.url).searchParams
    const selladorId = params.get('selladorId')
    const fecha = params.get('fecha')
    if (fecha !== null && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return apiError('Fecha inválida (YYYY-MM-DD)', 400)
    const [equipos, candidatos] = await Promise.all([
      prisma.equipoProduccion.findMany({
        where: selladorId ? { selladorId } : {},
        orderBy: { sellador: { nombre: 'asc' } },
        select: {
          id: true, selladorId: true, formaPago: true, updatedAt: true,
          sellador: { select: { nombre: true, activo: true } },
          miembros: { orderBy: { createdAt: 'asc' }, select: { trabajadorId: true, empaco: true, entubo: true, trabajador: { select: { nombre: true, rol: true, activo: true } } } },
        },
      }),
      // Quiénes pueden acompañar a un sellador: trabajadores activos de producción.
      prisma.trabajador.findMany({
        where: { activo: true, rol: { in: [...ROLES_PRODUCCION] } },
        orderBy: { nombre: 'asc' },
        select: { id: true, nombre: true, rol: true },
      }),
    ])
    // Con sellador: `ultimos` para «la oficina paga» (solo turnos de la oficina, como antes) y `sugerenciasReparto` para «el
    // sellador reparte» (lo del último turno con monto y, la primera vez, la tarifa de empacadores y entubadores).
    let ultimos: Record<string, UltimoMonto> = {}
    let sugerenciasReparto: Record<string, UltimoMonto> = {}
    if (selladorId) {
      const [deOficina, deCualquiera, tarifas] = await Promise.all([
        ultimosMontos(selladorId, true),
        ultimosMontos(selladorId, false),
        prisma.trabajador.findMany({
          where: { activo: true, rol: { in: ['EMPACADOR', 'ENTUBADOR'] } },
          select: { id: true, rol: true, comPacaAgua: true, comPacaHielo: true },
        }),
      ])
      ultimos = deOficina
      sugerenciasReparto = montosSugeridos(deCualquiera, tarifas)
    }
    // Sin sellador (pantalla Equipos): lo del último turno de cada equipo, solo como información.
    const ultimosPorSellador: Record<string, Record<string, UltimoMonto>> = {}
    if (!selladorId) {
      const listas = await Promise.all(equipos.map((e) => ultimosMontos(e.selladorId, true)))
      equipos.forEach((e, i) => { ultimosPorSellador[e.selladorId] = listas[i] })
    }
    // Con sellador y fecha: su tarifa de pacas vigente ese día, para mostrar el total del equipo mientras se llena.
    // Es solo referencia en pantalla; al guardar, el servidor vuelve a calcular todo.
    let tarifa: { comPacaAgua: number; comPacaHielo: number } | null = null
    if (selladorId && fecha) {
      const sellador = await prisma.trabajador.findUnique({ where: { id: selladorId }, select: { comPacaAgua: true, comPacaHielo: true, comBotellon: true } })
      if (sellador) {
        try {
          const t = await resolverTarifaProduccion(prisma, selladorId, fecha, {
            comPacaAgua: Number(sellador.comPacaAgua), comPacaHielo: Number(sellador.comPacaHielo), comBotellon: Number(sellador.comBotellon),
          })
          tarifa = { comPacaAgua: Number(t.comPacaAgua), comPacaHielo: Number(t.comPacaHielo) }
        } catch (e) {
          if (!(e instanceof TarifaNoInterpretableError)) throw e
        }
      }
    }
    return apiSuccess({
      equipos: equipos.map((e) => ({
        id: e.id, selladorId: e.selladorId, selladorNombre: e.sellador.nombre, selladorActivo: e.sellador.activo, formaPago: e.formaPago,
        actualizadoEn: e.updatedAt.toISOString(),
        miembros: e.miembros.map((m) => ({ trabajadorId: m.trabajadorId, nombre: m.trabajador.nombre, rol: m.trabajador.rol, activo: m.trabajador.activo, empaco: m.empaco, entubo: m.entubo })),
      })),
      candidatos,
      ...(selladorId ? { ultimosMontos: ultimos, sugerenciasReparto } : { ultimosPorSellador }),
      ...(selladorId && fecha ? { tarifa } : {}),
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error leyendo equipos de producción')
    return apiError('Error cargando los equipos', 500)
  }
}

/** Crea o reemplaza el equipo de un sellador. Una lista vacía deja al sellador solo. */
export async function PUT(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const userId = (authResult.user as { id?: string } | undefined)?.id

  let body: unknown
  try { body = await request.json() } catch { return apiError('JSON inválido', 400) }
  const parsed = EquipoGuardarSchema.safeParse(body)
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  const { selladorId, formaPago, miembros } = parsed.data
  if (miembros.some((m) => m.trabajadorId === selladorId)) return apiError('El sellador no puede ser miembro de su propio equipo', 422, { code: 'EQUIPO_AYUDANTE_ES_SELLADOR' })

  try {
    const equipo = await prisma.$transaction(async (tx) => {
      const ids = [selladorId, ...miembros.map((m) => m.trabajadorId)]
      const personas = await tx.trabajador.findMany({ where: { id: { in: ids } }, select: { id: true, rol: true, activo: true } })
      const sellador = personas.find((p) => p.id === selladorId)
      if (!sellador || !sellador.activo || sellador.rol !== 'SELLADOR') throw new Error('SELLADOR_INVALIDO')
      const invalido = miembros.find((m) => { const p = personas.find((x) => x.id === m.trabajadorId); return !p || !p.activo || !comisionaProduccion(p.rol) })
      if (invalido) throw new Error('MIEMBRO_INVALIDO')

      const antes = await tx.equipoProduccion.findUnique({ where: { selladorId }, select: { formaPago: true, miembros: { select: { trabajadorId: true, empaco: true, entubo: true } } } })
      const guardado = await tx.equipoProduccion.upsert({
        where: { selladorId },
        create: { selladorId, formaPago, miembros: { create: miembros } },
        update: { formaPago, miembros: { deleteMany: {}, create: miembros } },
        select: { id: true },
      })
      await logAudit({
        entidad: 'EquipoProduccion', registroId: guardado.id, accion: antes ? 'UPDATE' : 'CREATE',
        datos: { selladorId, antes, despues: { formaPago, miembros } }, usuarioId: userId,
      }, tx)
      return guardado
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    return apiSuccess({ equipo })
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown'
    if (msg === 'SELLADOR_INVALIDO') return apiError('El sellador no existe, no está activo o no tiene rol de sellador', 422, { code: 'SELLADOR_INVALIDO' })
    if (msg === 'MIEMBRO_INVALIDO') return apiError('Un miembro no está activo o no es de producción', 422, { code: 'EQUIPO_AYUDANTE_INVALIDO' })
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return apiError('Otra persona cambió este equipo al mismo tiempo. Vuelve a intentarlo.', 409, { code: 'EQUIPO_CONCURRENTE' })
    logger.error({ err: msg }, 'Error guardando equipo de producción')
    return apiError('Error guardando el equipo', 500)
  }
}
