import { WHERE_TRABAJADOR_REPARTO } from '@/lib/trabajador-reparto'
// TEMPORAL-SIN-EMBARQUE(#472): ¿está activa la gestión temporal y quiénes pueden
// ser el repartidor? Solo responde con datos al ADMIN; a cualquier otro rol le
// dice «apagada» para que la pantalla no muestre nada.
import { requireAuth } from '@/lib/auth-check'
import { apiSuccess } from '@/lib/api-response'
import { prisma } from '@/lib/prisma'
import { gestionAdminSinEmbarqueActiva } from '@/lib/gestion-admin'
import { exigiblesActivos } from '@/lib/exigibles-flag'

export async function GET() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const rol = (authResult as { user?: { role?: string } }).user?.role
  if (rol !== 'ADMIN' || !(await gestionAdminSinEmbarqueActiva())) {
    return apiSuccess({ activa: false, repartidores: [] as Array<{ id: string; nombre: string }> })
  }
  // #474: elegibilidad física compartida; nómina conserva su propio criterio de compensación.
  const repartidores = await prisma.trabajador.findMany({
    where: WHERE_TRABAJADOR_REPARTO,
    select: { id: true, nombre: true },
    orderBy: { nombre: 'asc' },
  })
  return apiSuccess({ activa: true, repartidores, fiadoParcialActivo: exigiblesActivos() })
}
