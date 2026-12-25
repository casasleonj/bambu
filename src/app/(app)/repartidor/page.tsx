import { prisma } from '@/lib/prisma'
import { RepartidorClient } from './repartidor-client'
import { requirePagePermission } from '@/lib/auth-guard'
import { getConfigBool } from '@/lib/config'
import { mapsLinkDeCoords, pickCoords } from '@/lib/geo/pedido-coords'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { leerDeudasRuta } from '@/lib/cobro-ruta-deudas'
import { productosParaRepartidor } from '@/lib/productos-repartidor'

export default async function RepartidorPage() {
  // requirePagePermission ya llama a auth() internamente y devuelve la sesión.
  // Antes: se llamaba auth() dos veces (line 9 + line 11), duplicando la
  // verificación JWT + consulta DB ~100ms innecesarios.
  const session = await requirePagePermission('view:repartidor')
  // session existe aquí (requirePagePermission redirect si no)

  const userId = session.user.id
  const userRole = session.user.role

  // Find trabajador linked to user. bloquearPrecios no depende de trabajador
  // ni de embarque — se carga en paralelo en vez de esperar a ambas queries.
  const [trabajador, bloquearPrecios, productosConfig] = await Promise.all([
    prisma.trabajador.findFirst({
      where: { userId },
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

  // Find open or en-ruta embarque (repartidor needs access during route)
  const embarque = await prisma.embarque.findFirst({
    where: { trabajadorId: trabajador.id, estado: { in: ['ABIERTO', 'EN_RUTA'] } },
    include: {
      ruta: { select: { nombre: true } },
      pedidos: {
        include: {
          cliente: {
            select: {
              id: true,
              nombre: true,
              apellido: true,
              telefono: true,
              direccion: true,
              lat: true,    // Bloque 2: para "Abrir en Maps" desde cada pedido
              lng: true,
              linkUbicacion: true,
            },
          },
          items: true,
        },
        orderBy: { numero: 'asc' },
      },
    },
    orderBy: { numero: 'desc' },
  })

  // BLOQUEAR_PRECIOS_REPARTIDOR — strip all monetary fields server-side when on.
  const maskPrices = bloquearPrecios && userRole === 'REPARTIDOR'

  // Batch-fetch business names so the driver view can prioritize the
  // negocio name over the owner name when a pedido is linked to one.
  // lat/lng: coords efectivas del negocio (regla pickCoords: negocio gana).
  const negocioIds = embarque
    ? [...new Set(embarque.pedidos.map(p => p.negocioId).filter(Boolean))] as string[]
    : []
  const negocios = negocioIds.length > 0
    ? await prisma.negocio.findMany({
        where: { id: { in: negocioIds } },
        // FIX: antes solo se pedían lat/lng — el conductor nunca podía ver
        // el texto de dirección del negocio (ni linkUbicacion como
        // respaldo), aunque el negocio tuviera destino propio distinto al
        // del cliente dueño.
        select: { id: true, nombre: true, lat: true, lng: true, direccion: true, barrio: true, linkUbicacion: true },
      })
    : []
  const negocioMap = new Map(negocios.map(n => [n.id, n]))

  // #1224: lo que cada cliente debía de antes, para que la hoja «Entregar» muestre el reparto. Se carga al abrir la
  // ruta (sirve sin señal); la hoja lo actualiza al abrirse si hay red. Con los precios ocultos no se cobra: nada.
  const pendientes = embarque && !maskPrices
    ? embarque.pedidos.filter(p => !['ENTREGADO', 'CANCELADO', 'ANULADO'].includes(p.estadoEntrega) && Number(p.saldo) > 0)
    : []
  const deudasRuta = pendientes.length
    ? await leerDeudasRuta(pendientes.map(p => ({ id: p.id, clienteId: p.clienteId, fecha: p.fecha, numero: p.numero })))
    : {}

  const embarqueData = embarque
    ? {
        ...embarque,
        fecha: embarque.fecha.toISOString(),
        horaSalida: embarque.horaSalida?.toISOString() || null,
        horaLlegada: embarque.horaLlegada?.toISOString() || null,
        createdAt: embarque.createdAt.toISOString(),
        updatedAt: embarque.updatedAt.toISOString(),
        // Bloque 2: pasar ordenVisita al cliente
        ordenVisita: embarque.ordenVisita,
        optimizadoEn: embarque.optimizadoEn?.toISOString() || null,
        pedidos: embarque.pedidos.map(p => {
          const negocioInfo = p.negocioId ? negocioMap.get(p.negocioId) : undefined
          // Coords efectivas del pedido: destino propio → negocio → cliente.
          const coordsEfectivas = pickCoords({ pedido: { lat: p.entregaLat, lng: p.entregaLng }, cliente: p.cliente, negocio: negocioInfo })
          // Dirección de texto efectiva (misma prioridad que coords) + el
          // linkUbicacion de la MISMA fuente que ganó, para que el
          // repartidor tenga un link a Maps cuando no hay dirección en
          // texto (ej. negocio con solo el link pegado).
          const direccionEfectiva = pickDireccionTexto({
            cliente: p.cliente,
            negocio: negocioInfo,
            overrideDireccion: p.direccionEntrega,
            overrideBarrio: p.barrioEntrega,
          })
          // Si el pedido tiene destino PROPIO (entregaLat/Lng), el link del
          // cliente/negocio apuntaría a otro sitio: se navega a SUS coords.
          const linkDestinoPropio = mapsLinkDeCoords(p.entregaLat, p.entregaLng)
          const linkUbicacionEfectivo = linkDestinoPropio ?? (direccionEfectiva.fuente === 'negocio'
            ? negocioInfo?.linkUbicacion ?? null
            : direccionEfectiva.fuente === 'cliente'
              ? p.cliente.linkUbicacion ?? null
              : (negocioInfo?.linkUbicacion ?? p.cliente.linkUbicacion ?? null))
          return {
            ...p,
            clienteId: p.clienteId,
            negocioId: p.negocioId,
            nombreCli: p.cliente.nombre,
            apellidoCli: p.cliente.apellido,
            nombreNegocioCli: negocioInfo?.nombre ?? null,
            fecha: p.fecha.toISOString(),
            fechaEntrega: p.fechaEntrega?.toISOString() || null,
            total: maskPrices ? 0 : Number(p.total),
            saldo: maskPrices ? 0 : Number(p.saldo),
            totalPagado: maskPrices ? 0 : Number(p.totalPagado),
            precioPacaAgua: maskPrices ? 0 : Number(p.precioPacaAgua),
            precioPacaHielo: maskPrices ? 0 : Number(p.precioPacaHielo),
            precioBotellonFab: maskPrices ? 0 : Number(p.precioBotellonFab),
            precioBotellonDom: maskPrices ? 0 : Number(p.precioBotellonDom),
            precioBolsaAgua: maskPrices ? 0 : Number(p.precioBolsaAgua),
            precioBolsaHielo: maskPrices ? 0 : Number(p.precioBolsaHielo),
            gpsLat: p.gpsLat ? Number(p.gpsLat) : null,
            gpsLng: p.gpsLng ? Number(p.gpsLng) : null,
            // Coords efectivas (para Maps y validación GPS del repartidor)
            lat: coordsEfectivas?.lat ?? null,
            lng: coordsEfectivas?.lng ?? null,
            // Dirección de texto + link de Maps efectivos (para mostrarle
            // algo legible al repartidor, no solo el botón de coords).
            direccionTexto: direccionEfectiva.direccion,
            barrioTexto: direccionEfectiva.barrio,
            linkUbicacionEfectivo,
            cliente: {
              ...p.cliente,
              lat: p.cliente.lat != null ? Number(p.cliente.lat) : null,
              lng: p.cliente.lng != null ? Number(p.cliente.lng) : null,
            },
            items: p.items.map(i => ({
              ...i,
              precio: maskPrices ? 0 : Number(i.precio),
              subtotal: maskPrices ? 0 : Number(i.subtotal),
            })),
          }
        }),
      }
    : null

  return (
    <RepartidorClient
      trabajador={{ id: trabajador.id, nombre: trabajador.nombre }}
      embarque={embarqueData ? JSON.parse(JSON.stringify(embarqueData)) : null}
      userRole={userRole}
      userId={userId ?? ''}
      preciosOcultos={maskPrices}
      productosConfig={productosConfig}
      deudasRuta={JSON.parse(JSON.stringify(deudasRuta))}
    />
  )
}
