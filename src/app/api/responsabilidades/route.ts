import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { prisma } from '@/lib/prisma'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { TIPOS_CASO_REVISION, clasificarCaso, resumenPorRepartidor } from '@/lib/casos-revision'
import { USUARIO_SISTEMA } from '@/lib/usuario-sistema'

const DIAS_RESUMEN = 30

/**
 * GET /api/responsabilidades — casos por revisar (#444, épica #447). Los casos ABIERTOS
 * de inventario y caja que dejó el cierre, el resumen por repartidor de los últimos 30
 * días (abiertos y revisados) y quién puede autorizar un descuento (administradores
 * activos). Misma regla de roles que POST /api/responsabilidades/[id]/resolver.
 */
export async function GET(_request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role

  try {
    const desde = new Date(Date.now() - DIAS_RESUMEN * 86_400_000)
    const select = {
      id: true, tipo: true, descripcion: true, montoEstimado: true, estado: true, createdAt: true, trabajadorId: true,
      trabajador: { select: { id: true, nombre: true } },
      embarque: { select: { id: true, numero: true, fecha: true } },
    } as const
    const [abiertos, recientes, autorizadores] = await Promise.all([
      prisma.responsibilityCase.findMany({
        where: { tipo: { in: [...TIPOS_CASO_REVISION] }, estado: { in: ['ABIERTA', 'EN_INVESTIGACION'] } },
        select, orderBy: { createdAt: 'desc' }, take: 200,
      }),
      prisma.responsibilityCase.findMany({
        where: { tipo: { in: [...TIPOS_CASO_REVISION] }, createdAt: { gte: desde } },
        select: { tipo: true, descripcion: true, montoEstimado: true, trabajadorId: true, trabajador: { select: { nombre: true } } },
      }),
      prisma.user.findMany({
        // El usuario técnico de los procesos automáticos no es una persona que autorice (QA ronda 3 del #447).
        where: { rol: 'ADMIN', activo: true, NOT: { username: { equals: USUARIO_SISTEMA, mode: 'insensitive' } } },
        select: { id: true, nombre: true, apellido: true, username: true },
        orderBy: { nombre: 'asc' },
      }),
    ])

    const casos = abiertos.map((c) => {
      const montoEstimado = c.montoEstimado == null ? null : Number(c.montoEstimado)
      return {
        id: c.id, tipo: c.tipo, descripcion: c.descripcion, montoEstimado, estado: c.estado,
        createdAt: c.createdAt.toISOString(),
        trabajador: { id: c.trabajador?.id ?? c.trabajadorId ?? '', nombre: c.trabajador?.nombre ?? 'Sin repartidor' },
        embarque: c.embarque ? { id: c.embarque.id, numero: c.embarque.numero, fecha: c.embarque.fecha.toISOString() } : null,
        ...clasificarCaso({ tipo: c.tipo, descripcion: c.descripcion, montoEstimado }),
      }
    })
    const resumen = resumenPorRepartidor(recientes.map((c) => ({
      trabajadorId: c.trabajadorId,
      trabajadorNombre: c.trabajador?.nombre ?? null,
      etiqueta: clasificarCaso({ tipo: c.tipo, descripcion: c.descripcion, montoEstimado: c.montoEstimado == null ? null : Number(c.montoEstimado) }).etiqueta,
    })))

    return apiSuccess({
      casos,
      resumen,
      diasResumen: DIAS_RESUMEN,
      autorizadores: autorizadores.map((u) => ({ id: u.id, nombre: [u.nombre, u.apellido].filter(Boolean).join(' ') || u.username })),
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error listando casos por revisar')
    return apiError('No se pudieron cargar los casos', 500)
  }
}
