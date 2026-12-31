import { pedidoParaCompromisoMision } from '@/lib/embarque-capacidad'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { mapsLinkDeCoords, pickCoords } from '@/lib/geo/pedido-coords'

/**
 * #1362: la proyección de Mi Ruta NO es el detalle administrativo.
 * SSR y refresco usan la misma selección positiva (sin spreads de registros
 * Prisma); nunca exponer stock de bodega, salarios, auditoría ni credenciales.
 */
const selectEmbarque = {
  id: true, numero: true, numeroDia: true, numeroViajeDia: true, jornadaDespacho: true, estado: true,
  ruta: { select: { nombre: true } },
  pacasAgua: true, pacasHielo: true, codigoVisita: true,
  ordenVisita: true, optimizadoEn: true,
  pedidos: {
    select: {
      id: true, numero: true, clienteId: true, negocioId: true,
      fecha: true, fechaEntrega: true, entregaNoAntesDe: true, promesaPagoFecha: true,
      estado: true, estadoEntrega: true, estadoPago: true, origen: true, recogerBotellon: true,
      total: true, totalPagado: true, saldo: true,
      cPacaAguaPed: true, cPacaHieloPed: true, cBotellonFabPed: true, cBotellonDomPed: true,
      cBolsaAguaPed: true, cBolsaHieloPed: true,
      direccionEntrega: true, barrioEntrega: true, entregaLat: true, entregaLng: true,
      cliente: { select: { id: true, nombre: true, apellido: true, telefono: true, direccion: true, barrio: true, lat: true, lng: true, linkUbicacion: true } },
      negocio: { select: { nombre: true, direccion: true, barrio: true, lat: true, lng: true, linkUbicacion: true } },
      reservaParcialEmbarque:true,
      items: { select: { id:true, producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true, precio: true, subtotal: true } },
    },
    orderBy: { numero: 'asc' },
  },
} satisfies Prisma.EmbarqueSelect

type EmbarqueSeleccionado = Prisma.EmbarqueGetPayload<{ select: typeof selectEmbarque }>
type Orden = { pedidoIds: string[]; distanciaKm: number; iteraciones: number; sinCoords: string[]; generadoEn: string }

/** No revelar IDs que ya salieron de la misión mediante un orden antiguo. */
export function ordenActual(orden: Prisma.JsonValue, pedidos: Set<string>): Orden | null {
  if (!orden || typeof orden !== 'object' || Array.isArray(orden)) return null
  const { pedidoIds, distanciaKm, iteraciones, sinCoords, generadoEn } = orden
  if (!Array.isArray(pedidoIds) || !Array.isArray(sinCoords) || typeof distanciaKm !== 'number' ||
      typeof iteraciones !== 'number' || typeof generadoEn !== 'string') return null
  const actuales = (ids: Prisma.JsonValue[]) => ids.filter((id): id is string => typeof id === 'string' && pedidos.has(id))
  // Si cambió el conjunto, la distancia histórica dejó de ser la de esta ruta.
  if (actuales(pedidoIds).length !== pedidoIds.length || actuales(sinCoords).length !== sinCoords.length) return null
  return { pedidoIds: actuales(pedidoIds), distanciaKm, iteraciones, sinCoords: actuales(sinCoords), generadoEn }
}

export function proyectarMiRuta(e: EmbarqueSeleccionado, ocultarPrecios: boolean) {
  const monto = (n: Prisma.Decimal) => ocultarPrecios ? 0 : Number(n)
  return {
    id: e.id, numero: e.numero, numeroDia: e.numeroDia, numeroViajeDia: e.numeroViajeDia,
    jornadaDespacho: e.jornadaDespacho?.toISOString().slice(0, 10) ?? null, estado: e.estado,
    ruta: e.ruta, pacasAgua: e.pacasAgua, pacasHielo: e.pacasHielo, codigoVisita: e.codigoVisita,
    ordenVisita: ordenActual(e.ordenVisita, new Set(e.pedidos.map(p => p.id))),
    optimizadoEn: e.optimizadoEn?.toISOString() ?? null,
    pedidos: e.pedidos.map(p => {
      const coords = pickCoords({ pedido: { lat: p.entregaLat, lng: p.entregaLng }, cliente: p.cliente, negocio: p.negocio })
      const direccion = pickDireccionTexto({ cliente: p.cliente, negocio: p.negocio,
        overrideDireccion: p.direccionEntrega, overrideBarrio: p.barrioEntrega })
      const link = mapsLinkDeCoords(p.entregaLat, p.entregaLng) ?? (direccion.fuente === 'negocio'
        ? p.negocio?.linkUbicacion ?? null
        : direccion.fuente === 'cliente'
          ? p.cliente.linkUbicacion ?? null
          : p.negocio?.linkUbicacion ?? p.cliente.linkUbicacion ?? null)
      let asignadas: ReturnType<typeof pedidoParaCompromisoMision>['items']|null=null
      let reservaNoVerificada=false
      if(p.reservaParcialEmbarque){
        try{asignadas=pedidoParaCompromisoMision({...p,embarqueId:e.id}).items??[]}
        catch{asignadas=[];reservaNoVerificada=true}
      }
      return {
        ...(reservaNoVerificada?{reservaNoVerificada:true}:{}),
        id: p.id, numero: p.numero, clienteId: p.clienteId, negocioId: p.negocioId,
        nombreCli: p.cliente.nombre, apellidoCli: p.cliente.apellido, nombreNegocioCli: p.negocio?.nombre ?? null,
        fecha: p.fecha.toISOString(), fechaEntrega: p.fechaEntrega?.toISOString() ?? null,
        entregaNoAntesDe: p.entregaNoAntesDe, promesaPagoFecha: p.promesaPagoFecha?.toISOString() ?? null,
        estado: p.estado, estadoEntrega: p.estadoEntrega, estadoPago: p.estadoPago, origen: p.origen, recogerBotellon: p.recogerBotellon,
        total: monto(p.total), totalPagado: monto(p.totalPagado), saldo: monto(p.saldo),
        cPacaAguaPed: p.cPacaAguaPed, cPacaHieloPed: p.cPacaHieloPed,
        cBotellonFabPed: p.cBotellonFabPed, cBotellonDomPed: p.cBotellonDomPed,
        cBolsaAguaPed: p.cBolsaAguaPed, cBolsaHieloPed: p.cBolsaHieloPed,
        lat: coords?.lat ?? null, lng: coords?.lng ?? null,
        direccionTexto: direccion.direccion ?? undefined, barrioTexto: direccion.barrio ?? undefined,
        linkUbicacionEfectivo: link,
        cliente: {
          id: p.cliente.id, nombre: p.cliente.nombre, telefono: p.cliente.telefono,
          direccion: p.cliente.direccion, lat: p.cliente.lat != null ? Number(p.cliente.lat) : null,
          lng: p.cliente.lng != null ? Number(p.cliente.lng) : null, linkUbicacion: p.cliente.linkUbicacion,
        },
        items: p.items.map(i => ({ producto: i.producto, cantPedido: i.cantPedido, cantEntrega: i.cantEntrega,
          ...(asignadas?{cantidadMision:asignadas.find(a=>a.producto===i.producto)?.cantPedido??0,regaloMision:asignadas.find(a=>a.producto===i.producto)?.cantRegaloPedido??0}:{}),
          cantRegaloPedido: i.cantRegaloPedido, cantRegaloEntrega: i.cantRegaloEntrega, precio: monto(i.precio), subtotal: monto(i.subtotal) })),
      }
    }),
  }
}

/** Propiedad actual y vínculo activo dentro de la consulta (no check y fetch separados). */
export async function leerMiRuta(userId: string, ocultarPrecios: boolean, embarqueId?: string) {
  const e = await prisma.embarque.findFirst({
    where: { trabajador: { userId, activo: true },
      ...(embarqueId ? { id: embarqueId } : { estado: { in: ['ABIERTO', 'EN_RUTA'] } }) },
    select: selectEmbarque,
    // El viaje en curso manda; si solo hay preparaciones, mostrar la próxima
    // salida programada, no el último ID creado. Sin hora al final; empate estable.
    // EstadoEmbarque PostgreSQL: ABIERTO < EN_RUTA (solo estos dos en la búsqueda activa).
    orderBy: [{ estado: 'desc' }, { horaSalida: { sort: 'asc', nulls: 'last' } }, { numero: 'asc' }, { id: 'asc' }],
  })
  if (!e) return null
  const deudas = ocultarPrecios ? [] : e.pedidos
    .filter(p => !['ENTREGADO', 'CANCELADO', 'ANULADO'].includes(p.estadoEntrega) && Number(p.saldo) > 0)
    .map(p => ({ id: p.id, clienteId: p.clienteId, fecha: p.fecha, numero: p.numero }))
  return { embarque: proyectarMiRuta(e, ocultarPrecios), deudas }
}
