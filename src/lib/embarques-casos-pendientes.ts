import type { PrismaClient } from '@prisma/client'
import { TIPOS_CASO_REVISION } from '@/lib/casos-revision'
import { canRevisarCasos } from '@/lib/permissions'

export interface ResumenCasosPendientesEmbarque {
  otros: number
  faltanteCaja: { cantidad: number; monto: number | null }
}

/** Una consulta en lote, sin casos #865 ni importes a roles fuera del flujo de revisión. */
export async function cargarResumenCasosPendientesEmbarques(
  db: Pick<PrismaClient, 'responsibilityCase'>,
  ids: readonly string[],
  role?: string | null,
): Promise<Map<string, ResumenCasosPendientesEmbarque>> {
  const resumen = new Map<string, ResumenCasosPendientesEmbarque>()
  if (!ids.length || !canRevisarCasos(role)) return resumen
  const grupos = await db.responsibilityCase.groupBy({
    by: ['embarqueId', 'tipo'],
    where: { embarqueId: { in: [...ids] }, tipo: { in: [...TIPOS_CASO_REVISION] }, fiadoConciliacion: { is: null }, estado: { in: ['ABIERTA', 'EN_INVESTIGACION'] } },
    _count: { _all: true }, _sum: { montoEstimado: true },
  })
  for (const grupo of grupos) {
    if (!grupo.embarqueId) continue
    const r = resumen.get(grupo.embarqueId) ?? { otros: 0, faltanteCaja: { cantidad:0, monto:0 } }
    if (grupo.tipo === 'FALTANTE_CAJA') r.faltanteCaja = { cantidad: grupo._count._all, monto: grupo._sum.montoEstimado === null ? null : Number(grupo._sum.montoEstimado) }
    else r.otros += grupo._count._all
    resumen.set(grupo.embarqueId,r)
  }
  return resumen
}
