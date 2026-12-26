import type { PrismaClient } from '@prisma/client'

/**
 * Casos de responsabilidad de un embarque, ya serializados para su detalle.
 * - `responsibilityCases`: los abiertos (panel «Estado operativo»).
 * - `casosResueltos` (#1319, decisión del dueño «Mostrar historial»): los resueltos, de solo
 *   lectura, con quién y cuándo.
 * Lo usan la página del detalle y `GET /api/embarques/[id]` (que la página usa para refrescar),
 * para que el refresco no borre ninguno de los dos.
 */
export async function cargarCasosEmbarque(
  db: Pick<PrismaClient, 'responsibilityCase'>,
  embarqueId: string,
) {
  const casos = await db.responsibilityCase.findMany({
    where: { embarqueId },
    select: {
      id: true, tipo: true, descripcion: true, montoEstimado: true, estado: true,
      resueltoAt: true, hechoEconomicoTipo: true,
      fiadoConciliacion: { select: { id: true } },
      trabajador: { select: { nombre: true } },
      resueltoPor: { select: { nombre: true, username: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
  const monto = (m: unknown) => (m != null ? Number(m) : null)
  return {
    responsibilityCases: casos
      .filter((c) => c.estado === 'ABIERTA' || c.estado === 'EN_INVESTIGACION')
      .map((c) => ({ id: c.id, tipo: c.tipo, descripcion: c.descripcion, montoEstimado: monto(c.montoEstimado), estado: c.estado, revisionEmbarque: c.fiadoConciliacion === null && c.tipo === 'FALTANTE_CAJA' })),
    casosResueltos: casos
      .filter((c) => c.estado === 'RESUELTA_CON_CARGO' || c.estado === 'RESUELTA_SIN_CARGO' || c.estado === 'CERRADA')
      .map((c) => ({
        id: c.id,
        tipo: c.tipo,
        descripcion: c.descripcion,
        montoEstimado: monto(c.montoEstimado),
        estado: c.estado,
        trabajadorNombre: c.trabajador?.nombre ?? null,
        resueltoPorNombre: c.resueltoPor ? (c.resueltoPor.nombre || c.resueltoPor.username) : null,
        resueltoAt: c.resueltoAt ? c.resueltoAt.toISOString() : null,
        hechoEconomicoTipo: c.hechoEconomicoTipo ?? null,
      })),
  }
}
