import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { auth } from '@/lib/auth'
import AutorizacionDescuentoPanel from '../autorizacion-descuento-panel'

/**
 * #569: página mínima para registrar la autorización de descuento de un trabajador. La usa el ASISTENTE, que no ve la ficha completa
 * (#566: nómina y deudas); ADMIN la registra aquí o en la pestaña Deudas, y CONTADOR solo la consulta.
 */
export default async function AutorizacionDescuentoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const rol = ((await auth())?.user as { role?: string } | undefined)?.role ?? ''
  if (!['ADMIN', 'ASISTENTE', 'CONTADOR'].includes(rol)) redirect('/trabajadores')

  const trabajador = await prisma.trabajador.findUnique({ where: { id }, select: { id: true, nombre: true } })
  if (!trabajador) notFound()

  return (
    <div className="mx-auto max-w-xl">
      <Link href="/trabajadores" className="text-sm text-gray-500 hover:text-gray-700">&larr; Volver</Link>
      <h1 className="mb-4 mt-2 text-2xl font-bold text-gray-800">{trabajador.nombre}</h1>
      <AutorizacionDescuentoPanel trabajadorId={trabajador.id} puedeEditar={rol === 'ADMIN' || rol === 'ASISTENTE'} />
    </div>
  )
}
