import { prisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { RepartidorClient } from './repartidor-client'
import { requirePagePermission } from '@/lib/auth-guard'
import { getConfigBool } from '@/lib/config'
import { leerMiRuta } from '@/lib/mi-ruta-servidor'
import { leerDeudasRuta } from '@/lib/cobro-ruta-deudas'
import { productosParaRepartidor } from '@/lib/productos-repartidor'

export default async function RepartidorPage() {
  // requirePagePermission ya llama a auth() internamente y devuelve la sesión.
  // Antes: se llamaba auth() dos veces (line 9 + line 11), duplicando la
  // verificación JWT + consulta DB ~100ms innecesarios.
  const session = await requirePagePermission('view:repartidor')
  // session existe aquí (requirePagePermission redirect si no)

  const userId = session.user.id
  if (!userId) redirect('/login')
  const userRole = session.user.role

  // Find trabajador linked to user. bloquearPrecios no depende de trabajador
  // ni de embarque — se carga en paralelo en vez de esperar a ambas queries.
  const [trabajador, bloquearPrecios, productosConfig] = await Promise.all([
    prisma.trabajador.findFirst({
      where: { userId, activo: true },
      select: { id: true, nombre: true },
    }),
    getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false),
    // #1299: qué productos aplican a domicilio, sin precios (antes el cliente pedía /api/productos/configs → 403).
    productosParaRepartidor(),
  ])

  if (!trabajador) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <svg className="w-12 h-12 text-gray-400 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
        </svg>
        <h3 className="text-lg font-medium text-gray-900">No tienes perfil de repartidor</h3>
        <p className="text-sm text-gray-500 mt-2">Contacta al administrador para asignarte como repartidor.</p>
      </div>
    )
  }

  // Mismo DTO y control de propiedad que el refresco de la misión.
  const maskPrices = bloquearPrecios && userRole === 'REPARTIDOR'
  const ruta = await leerMiRuta(userId, maskPrices)
  const deudasRuta = ruta?.deudas.length ? await leerDeudasRuta(ruta.deudas) : {}

  return (
    <RepartidorClient
      key={`${userId}:${ruta?.embarque.id ?? 'sin-ruta'}`}
      trabajador={{ id: trabajador.id, nombre: trabajador.nombre }}
      embarque={ruta?.embarque ?? null}
      userRole={userRole}
      userId={userId ?? ''}
      preciosOcultos={maskPrices}
      productosConfig={productosConfig}
      deudasRuta={JSON.parse(JSON.stringify(deudasRuta))}
    />
  )
}
