import { auth } from '@/lib/auth'
import ProduccionClient from './produccion-client'

/** #1207: `?fecha=YYYY-MM-DD` abre Producción en ese día (el cierre enlaza aquí para registrar o completar el conteo final).
 *  #1306: el rol de la sesión decide qué se muestra (el sellador solo lee su historial); el servidor vuelve a validarlo. */
export default async function ProduccionPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const [{ fecha }, session] = await Promise.all([searchParams, auth()])
  const rol = (session?.user as { role?: string } | undefined)?.role ?? null
  return <ProduccionClient fechaInicial={typeof fecha === 'string' ? fecha : undefined} rol={rol} />
}
