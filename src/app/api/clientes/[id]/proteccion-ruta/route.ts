import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { prisma } from '@/lib/prisma'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN], auth)
  if (role instanceof Response) return role
  const { id } = await params
  const cliente = await prisma.cliente.findUnique({ where: { id }, select: {
    protegerEntregaRuta: true,
    negocios: { select: { id: true, nombre: true, protegerEntregaRuta: true }, orderBy: { nombre: 'asc' } },
  } })
  return cliente ? apiSuccess({ cliente }) : apiError('Cliente no encontrado.', 404)
}

const Schema = z.object({ negocioId: z.string().min(1).optional(), proteger: z.boolean() })
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN], auth)
  if (role instanceof Response) return role
  const { id } = await params
  const parsed = Schema.safeParse(await request.json())
  if (!parsed.success) return apiError('Indica el destino y su protección.', 400)
  const { negocioId, proteger } = parsed.data
  return prisma.$transaction(async tx => {
    // Mismo orden de filas que la reasignación: primero titular, luego negocio.
    const c = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Cliente" WHERE id = ${id} FOR UPDATE`
    if (!c.length) return apiError('Cliente no encontrado.', 404)
    if (negocioId) {
      const n = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Negocio" WHERE id = ${negocioId} AND "clienteId" = ${id} FOR UPDATE`
      if (!n.length) return apiError('El negocio no pertenece a este titular.', 404)
      await tx.negocio.update({ where: { id: negocioId }, data: { protegerEntregaRuta: proteger } })
    } else {
      await tx.cliente.update({ where: { id }, data: { protegerEntregaRuta: proteger } })
    }
    await logAudit({ entidad: negocioId ? 'Negocio' : 'Cliente', registroId: negocioId ?? id, accion: 'UPDATE',
      usuarioId: auth.user?.id, datos: { accion: 'PROTECCION_ENTREGA_RUTA', proteger, clienteId: id } }, tx)
    return apiSuccess({ proteger })
  })
}
