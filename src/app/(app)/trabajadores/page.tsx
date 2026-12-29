import { prisma } from '@/lib/prisma'
import { auth } from '@/lib/auth'
import { conDeudaPendiente } from '@/lib/trabajadores-deuda'
import TrabajadoresClient from './trabajadores-client'

export default async function TrabajadoresPage() {
  const session = await auth()
  // Crear, editar y desactivar trabajadores es solo del ADMIN (las rutas responden 403 al resto).
  const rol = (session?.user as { role?: string } | undefined)?.role
  const soloLectura = rol !== 'ADMIN'
  // #570: abonar a una deuda del trabajador (el efectivo entra a la caja) es de ADMIN y ASISTENTE.
  const puedeAbonar = rol === 'ADMIN' || rol === 'ASISTENTE'
  const trabajadores = await prisma.trabajador.findMany({
    // #863: catálogo administrativo completo; el cliente filtra activos por defecto.
    orderBy: { nombre: 'asc' },
    ...(rol === 'ADMIN' ? { include: { user: { select: { username: true } } } } : {}),
  })

  // #566: deuda pendiente calculada en el servidor (una consulta agrupada).
  // Si falla, cada trabajador llega con `deudaPendiente: null` y la lista se muestra igual.
  const conDeuda = await conDeudaPendiente(trabajadores)

  // Serialize to plain JSON to handle Prisma Decimal and Date objects
  const serialized = JSON.parse(JSON.stringify(conDeuda))

  return <TrabajadoresClient initialTrabajadores={serialized} soloLectura={soloLectura} puedeAbonar={puedeAbonar} />
}
