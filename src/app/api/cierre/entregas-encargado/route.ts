import { esConciliacion865Protegida, MENSAJE_CONCILIACION_865_PROTEGIDA, CONCILIACION_865_PROTEGIDA } from '@/lib/fiado-conciliacion-guardas-865'
// #1222 fase 2 — entrega al encargado del dinero del efectivo cobrado después del cierre.
//
// Nadie escribe montos: la pantalla manda QUÉ cobros se entregaron y A QUIÉN; el servidor vuelve a leer
// los cobros posteriores al cierre de ese día con la misma regla de la caja, comprueba que cada uno sea
// efectivo con algo que entregar y que no se haya entregado antes, y calcula el total. Un cobro se
// entrega una sola vez (único en la base, también ante dos pestañas o el doble clic). La entrega no se
// edita ni se borra, y no cambia el cierre guardado ni ninguna caja.
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { leerCobrosPostCierre, idCobro, type CobroPostCierre } from '@/lib/cobros-post-cierre'

const ids = z.array(z.string().min(1).max(64)).max(500).default([])
const EntregaSchema = z.object({
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  encargadoId: z.string().min(1).max(64),
  pagoIds: ids,
  abonoIds: ids,
  ingresoSaldoFavorIds: ids,
})

const nombreDe = (u: { nombre: string; username: string }) => u.nombre?.trim() || u.username

class EntregaError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) { super(message) }
}

/** Personas activas que pueden recibir el dinero (encargado). Solo ADMIN, que es quien marca la entrega. */
export async function GET() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN', authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    const usuarios = await prisma.user.findMany({
      where: { activo: true },
      select: { id: true, nombre: true, username: true },
      orderBy: [{ nombre: 'asc' }, { username: 'asc' }],
    })
    return apiSuccess({ encargados: usuarios.map(u => ({ id: u.id, nombre: nombreDe(u) })) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error en GET /api/cierre/entregas-encargado')
    return apiError('No se pudo leer la lista de encargados.', 500)
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN', authResult)
  if (roleCheck instanceof Response) return roleCheck
  const usuarioId = (authResult.user as { id?: string } | undefined)?.id
  if (!usuarioId) return apiError('No autorizado', 401)

  let body: unknown
  try { body = await request.json() } catch { return apiError('Solicitud inválida', 400) }
  const parsed = EntregaSchema.safeParse(body)
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  const { fecha, encargadoId, pagoIds, abonoIds, ingresoSaldoFavorIds } = parsed.data
  const pedidos = [...pagoIds, ...abonoIds, ...ingresoSaldoFavorIds]
  if (pedidos.length === 0) return apiError('Marca al menos un cobro para entregar.', 400)
  if (new Set(pedidos).size !== pedidos.length) return apiError('Un cobro está repetido en la entrega.', 400)

  try {
    const resultado = await prisma.$transaction(async tx => {
      const inicio = startOfDayInBogota(fecha)
      const cierre = await tx.cierreDia.findUnique({ where: { fecha: inicio }, select: { horaCierre: true, createdAt: true } })
      if (!cierre) throw new EntregaError(409, 'Ese día no está cerrado: el efectivo de ese día se cuenta en su cierre.', 'DIA_SIN_CIERRE')
      const encargado = await tx.user.findUnique({ where: { id: encargadoId }, select: { id: true, nombre: true, username: true, activo: true } })
      if (!encargado || !encargado.activo) throw new EntregaError(422, 'Elige a una persona activa como encargado del dinero.', 'ENCARGADO_INVALIDO')

      const { filas } = await leerCobrosPostCierre(tx, {
        horaCierre: cierre.horaCierre ?? cierre.createdAt,
        finDia: new Date(inicio.getTime() + 86_400_000),
      })
      const porId = new Map(filas.map(f => [idCobro(f), f]))
      const elegidos: CobroPostCierre[] = []
      const pedir = (lista: string[], campo: 'pagoId' | 'abonoId' | 'ingresoSaldoFavorId') => {
        for (const id of lista) {
          const f = porId.get(id)
          if (!f || f[campo] !== id) {
            throw new EntregaError(422, 'Un cobro marcado no es de después del cierre de ese día. Recarga la pantalla.', 'COBRO_FUERA_DEL_CIERRE')
          }
          if (f.entrega) {
            throw new EntregaError(409, `Ese cobro ya estaba marcado como entregado a ${f.entrega.encargado}. No se registró otra entrega.`, 'COBRO_YA_ENTREGADO')
          }
          if (!f.entregable) {
            throw new EntregaError(422, f.esEfectivo
              ? 'Un cobro marcado ya fue corregido y no queda dinero por entregar. Recarga la pantalla.'
              : 'Solo se entrega efectivo; los pagos digitales no se entregan.', 'COBRO_NO_ENTREGABLE')
          }
          elegidos.push(f)
        }
      }
      pedir(pagoIds, 'pagoId')
      pedir(abonoIds, 'abonoId')
      pedir(ingresoSaldoFavorIds, 'ingresoSaldoFavorId')

      const totalCentavos = elegidos.reduce((t, f) => t + Math.round(f.neto * 100), 0)
      const entrega = await tx.entregaEncargado.create({
        data: {
          fecha: new Date(`${fecha}T00:00:00.000Z`),
          encargadoId,
          registradaPorId: usuarioId,
          total: new Prisma.Decimal(totalCentavos).div(100),
          items: {
            create: elegidos.map(f => ({
              pagoId: f.pagoId, abonoId: f.abonoId, ingresoSaldoFavorId: f.ingresoSaldoFavorId,
              monto: new Prisma.Decimal(Math.round(f.neto * 100)).div(100),
            })),
          },
        },
        select: { id: true, createdAt: true },
      })
      await logAudit({
        entidad: 'EntregaEncargado', registroId: entrega.id, accion: 'CREATE', usuarioId,
        datos: { fecha, encargadoId, total: totalCentavos / 100, cobros: elegidos.map(idCobro) },
      }, tx)
      return { id: entrega.id, total: totalCentavos / 100, cantidad: elegidos.length, encargado: nombreDe(encargado), at: entrega.createdAt.toISOString() }
    })
    return apiSuccess({ entrega: resultado }, 201)
  } catch (error) {
    if (esConciliacion865Protegida(error)) return apiError(MENSAJE_CONCILIACION_865_PROTEGIDA, 409, { code: CONCILIACION_865_PROTEGIDA })
    if (error instanceof EntregaError) return apiError(error.message, error.status, { code: error.code })
    // Dos solicitudes a la vez con el mismo cobro: el único de la base deja pasar solo una.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return apiError('Ese cobro ya estaba marcado como entregado. No se registró otra entrega.', 409, { code: 'COBRO_YA_ENTREGADO' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error en POST /api/cierre/entregas-encargado')
    return apiError('No se pudo guardar la entrega. No se marcó nada; inténtalo de nuevo.', 500)
  }
}
