import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth-check'
import { canRevisarCasos } from '@/lib/permissions'
import { CasosPorRevisarClient } from './casos-por-revisar-client'

/** #444 (épica #447): casos que dejó el cierre, hasta que alguien los revise. Solo ADMIN y ASISTENTE. */
export default async function CasosPorRevisarPage() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return null
  const session = authResult as { user?: { id?: string; role?: string } }
  if (!canRevisarCasos(session.user?.role)) redirect('/embarques')
  return <CasosPorRevisarClient />
}
