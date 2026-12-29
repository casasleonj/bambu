import { ACCION_CASO_INVENTARIO_CIERRE, esDiferenciaInventarioNoVerificada } from '@/lib/casos-inventario'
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
    const embarqueId = _request?.nextUrl?.searchParams.get('embarqueId') || undefined
    const desde = new Date(Date.now() - DIAS_RESUMEN * 86_400_000)
    const select = {
      id: true, tipo: true, descripcion: true, montoEstimado: true, estado: true, createdAt: true, trabajadorId: true,
      trabajador: { select: { id: true, nombre: true } },
      embarque: { select: { id: true, numero: true, fecha: true } },
    } as const
    const [abiertos, recientes, autorizadores] = await Promise.all([
      prisma.responsibilityCase.findMany({
        where: { fiadoConciliacion: { is: null }, tipo: { in: [...TIPOS_CASO_REVISION] }, estado: { in: ['ABIERTA', 'EN_INVESTIGACION'] }, ...(embarqueId ? { embarqueId } : {}) },
        select, orderBy: { createdAt: 'desc' }, take: 200,
      }),
      prisma.responsibilityCase.findMany({
        where: { fiadoConciliacion: { is: null }, tipo: { in: [...TIPOS_CASO_REVISION] }, createdAt: { gte: desde } },
        select: { id:true, tipo: true, descripcion: true, montoEstimado: true, trabajadorId: true, trabajador: { select: { nombre: true } } },
      }),
      prisma.user.findMany({
        // El usuario técnico de los procesos automáticos no es una persona que autorice (QA ronda 3 del #447).
        where: { rol: 'ADMIN', activo: true, NOT: { username: { equals: USUARIO_SISTEMA, mode: 'insensitive' } } },
        select: { id: true, nombre: true, apellido: true, username: true },
        orderBy: { nombre: 'asc' },
      }),
    ])

    // #1029 HU-03-B: casos de inventario que dejó el cierre: se pueden corregir con un ajuste. Y los ya revisados con
    // ajuste en la ventana, para que un administrador corrija un ajuste que quedó mal (una línea nueva, nada se borra).
    const evidenciaInventario=await prisma.historial.findMany({
      where:{entidad:'ResponsibilityCase',accion:ACCION_CASO_INVENTARIO_CIERRE,registroId:{in:[...new Set([...abiertos,...recientes].map(c=>c.id))]}},
      select:{registroId:true,datos:true},
    })
    const conDatosInventario=new Set(evidenciaInventario.map(h=>h.registroId))
    const porVerificar=new Set(evidenciaInventario.filter(h=>esDiferenciaInventarioNoVerificada(h.datos)).map(h=>h.registroId))
    const ajustados = await prisma.ajusteInventario.findMany({
      where: { createdAt: { gte: desde } }, orderBy: { createdAt: 'asc' },
      select: { id: true, casoId: true, cantidad: true, motivo: true, dia: true, corrigeAId: true, createdAt: true,
        caso: { select: { descripcion: true, trabajador: { select: { nombre: true } } } } },
    })
    const porCaso = new Map<string, { casoId: string; descripcion: string; trabajador: string; total: number; ajustes: { id: string; cantidad: number; motivo: string; dia: string; correccion: boolean }[] }>()
    for (const a of ajustados) {
      const g = porCaso.get(a.casoId) ?? { casoId: a.casoId, descripcion: a.caso.descripcion, trabajador: a.caso.trabajador?.nombre ?? 'Sin sellador', total: 0, ajustes: [] }
      g.total += a.cantidad
      g.ajustes.push({ id: a.id, cantidad: a.cantidad, motivo: a.motivo, dia: a.dia.toISOString(), correccion: a.corrigeAId !== null })
      porCaso.set(a.casoId, g)
    }
    const esAdmin = (auth.user as { role?: string } | undefined)?.role === ROLES.ADMIN

    const casos = abiertos.map((c) => {
      const montoEstimado = c.montoEstimado == null ? null : Number(c.montoEstimado)
      return {
        id: c.id, tipo: c.tipo, descripcion: c.descripcion, montoEstimado, estado: c.estado,
        createdAt: c.createdAt.toISOString(),
        trabajador: { id: c.trabajador?.id ?? c.trabajadorId ?? '', nombre: c.trabajador?.nombre ?? 'Sin repartidor' },
        embarque: c.embarque ? { id: c.embarque.id, numero: c.embarque.numero, fecha: c.embarque.fecha.toISOString() } : null,
        ...clasificarCaso({ tipo: c.tipo, descripcion: c.descripcion, montoEstimado, diferenciaNoVerificada:porVerificar.has(c.id) }),
        corrigeInventario: conDatosInventario.has(c.id),
      }
    })
    const resumen = resumenPorRepartidor(recientes.map((c) => ({
      trabajadorId: c.trabajadorId,
      trabajadorNombre: c.trabajador?.nombre ?? null,
      etiqueta: clasificarCaso({ tipo: c.tipo, descripcion: c.descripcion, montoEstimado: c.montoEstimado == null ? null : Number(c.montoEstimado), diferenciaNoVerificada:porVerificar.has(c.id) }).etiqueta,
    })))

    return apiSuccess({
      casos,
      resumen,
      diasResumen: DIAS_RESUMEN,
      ajustesInventario: [...porCaso.values()],
      puedeCorregirAjuste: esAdmin,
      autorizadores: autorizadores.map((u) => ({ id: u.id, nombre: [u.nombre, u.apellido].filter(Boolean).join(' ') || u.username })),
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error listando casos por revisar')
    return apiError('No se pudieron cargar los casos', 500)
  }
}
