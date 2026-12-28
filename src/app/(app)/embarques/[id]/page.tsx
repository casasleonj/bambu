import { WHERE_TRABAJADOR_REPARTO } from '@/lib/trabajador-reparto'
import { cargarCasosEmbarque } from '@/lib/embarque-casos'
import { notFound } from 'next/navigation'
import { requireAuth, requireOwnership } from '@/lib/auth-check'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import type { Role } from '@/lib/constants'
import { userCan } from '@/lib/permissions'
import { leerConResumenFisico } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { calcularPacasEmbarque, calcularPesoEmbarque, getCapacidadInfo, PESOS_KG } from '@/lib/embarque-capacidad'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { mapsLinkDeCoords } from '@/lib/geo/pedido-coords'
import { EmbarqueClient } from './embarque-client'
import type { EmbarqueDetalle } from './types'
import type { Trabajador, Ruta } from '../embarques-client/types'

interface EmbarquePageProps {
  params: Promise<{ id: string }>
}

export default async function EmbarquePage({ params }: EmbarquePageProps) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return null

  const session = authResult as { user?: { id?: string; role?: string } }
  const { id } = await params

  const hasAccess = await requireOwnership('embarque', id, {
    id: session.user?.id || '',
    role: session.user?.role,
  })
  if (!hasAccess) return notFound()

  // embarqueRaw, deudasRaw, casosRaw, trabajadoresRaw y rutasRaw
  // son independientes entre sí (solo dependen del `id`, no del resultado de
  // embarqueRaw) — se cargan en un solo Promise.all en vez de round trips
  // secuenciales.
  const leerDetalle = (db: Prisma.TransactionClient) => db.embarque.findUnique({
      where: { id },
      include: {
        trabajador: {
          select: {
            id: true,
            nombre: true,
            capacidadKg: true,
            comPacaAgua: true,
            comPacaHielo: true,
            comBotellon: true,
            comRepartAgua: true,
            comRepartHielo: true,
            comRepartBotellon: true,
          },
        },
        ruta: { select: { id: true, nombre: true } },
        productos: true,
        pedidos: {
          take: 50,
          select: {
            id: true,
            numero: true,
            estado: true,
            estadoEntrega: true,
            estadoPago: true,
            origen: true,
            total: true,
            totalPagado: true,
            saldo: true,
            cPacaAguaPed: true,
            cPacaHieloPed: true,
            cBotellonFabPed: true,
            cBotellonDomPed: true,
            cBolsaAguaPed: true,
            cBolsaHieloPed: true,
            cPacaAguaEnt: true,
            cPacaHieloEnt: true,
            cBotellonFabEnt: true,
            cBotellonDomEnt: true,
            cBolsaAguaEnt: true,
            cBolsaHieloEnt: true,
            // #353: solo los pedidos con recogida marcada muestran «Botellón por recoger».
            recogerBotellon: true,
            items: { select: { producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } },
            negocioId: true,
            direccionEntrega: true,
            barrioEntrega: true,
            entregaLat: true,
            entregaLng: true,
            cliente: { select: { id: true, nombre: true, direccion: true, barrio: true, telefono: true, linkUbicacion: true } },
          },
          orderBy: { numero: 'asc' },
        },
      },
    })
  const [lectura, deudasRaw, casosRaw, trabajadoresRaw, rutasRaw] = await Promise.all([
    userCan(session.user?.role as Role | undefined, 'view:embarques')
      ? leerConResumenFisico(prisma, leerDetalle, fila => fila ? [fila.id] : [])
      : leerDetalle(prisma).then(value => ({ value, resumenes: null })),
    prisma.deudaTrabajador.findMany({
      where: { embarqueId: id },
      select: { id: true, montoOriginal: true, montoPendiente: true, tipo: true, descripcion: true },
      orderBy: { createdAt: 'desc' },
    }),
    // Casos de responsabilidad ABIERTOS del embarque (contrato §13 /
    // 03-exception-model.md: MONEY_MISMATCH ← ResponsibilityCase). El cierre ya
    // NO crea deuda automática; deja ResponsibilityCase PENDIENTE de resolución.
    // #1319: abiertos y resueltos, con el mismo cargador que usa el refresco.
    cargarCasosEmbarque(prisma, id),
    prisma.trabajador.findMany({
      where: WHERE_TRABAJADOR_REPARTO,
      select: {
        id: true,
        nombre: true,
        capacidadKg: true,
        comPacaAgua: true,
        comPacaHielo: true,
        comBotellon: true,
        comRepartAgua: true,
        comRepartHielo: true,
        comRepartBotellon: true,
      },
      orderBy: { nombre: 'asc' },
    }),
    prisma.ruta.findMany({
      select: { id: true, nombre: true, repartidorId: true },
      orderBy: { nombre: 'asc' },
    }),
  ])

  const embarqueRaw = lectura.value
  if (!embarqueRaw) {
    notFound()
  }

  // FIX: esta página nunca consultaba Negocio — el barrio mostrado en cada
  // fila de pedido era siempre el del cliente, incluso cuando el pedido
  // estaba destinado a un negocio/sucursal con su propia dirección (mismo
  // patrón ya usado en /repartidor: negocio gana, fallback a cliente).
  const negocioIds = [...new Set(embarqueRaw.pedidos.map((p) => p.negocioId).filter(Boolean))] as string[]
  const negocios = negocioIds.length > 0
    ? await prisma.negocio.findMany({
        where: { id: { in: negocioIds } },
        select: { id: true, direccion: true, barrio: true, linkUbicacion: true },
      })
    : []
  const negocioMap = new Map(negocios.map((n) => [n.id, n]))

  const totalPacas = embarqueRaw.productos && embarqueRaw.productos.length > 0
    ? embarqueRaw.productos.reduce((sum, p) => sum + p.cargadas, 0)
    : calcularPacasEmbarque(embarqueRaw.pedidos)

  const pesoKg = embarqueRaw.productos && embarqueRaw.productos.length > 0
    ? embarqueRaw.productos.reduce(
        (sum, p) => {
          const key = p.producto as keyof typeof PESOS_KG
          const peso = key in PESOS_KG ? PESOS_KG[key] : 0
          return sum + p.cargadas * peso
        },
        0,
      )
    : calcularPesoEmbarque(embarqueRaw.pedidos)

  const capacidadKg = embarqueRaw.trabajador.capacidadKg || 500
  const capacidadInfo = getCapacidadInfo(totalPacas, pesoKg, capacidadKg)

  const trabajadorRaw = embarqueRaw.trabajador
  const trabajador = {
    id: trabajadorRaw.id,
    nombre: trabajadorRaw.nombre,
    capacidadKg: Number(trabajadorRaw.capacidadKg || 0),
    comPacaAgua: Number(trabajadorRaw.comPacaAgua || 0),
    comPacaHielo: Number(trabajadorRaw.comPacaHielo || 0),
    comBotellon: Number(trabajadorRaw.comBotellon || 0),
    comRepartAgua: Number(trabajadorRaw.comRepartAgua || 0),
    comRepartHielo: Number(trabajadorRaw.comRepartHielo || 0),
    comRepartBotellon: Number(trabajadorRaw.comRepartBotellon || 0),
  }

  const embarque: EmbarqueDetalle = {
    id: embarqueRaw.id,
    numero: embarqueRaw.numero,
    numeroDia: embarqueRaw.numeroDia,
    numeroViajeDia: embarqueRaw.numeroViajeDia,
    jornadaDespacho: embarqueRaw.jornadaDespacho?.toISOString() ?? null,
    despachadoAt: embarqueRaw.despachadoAt?.toISOString() ?? null,
    fecha: embarqueRaw.fecha.toISOString(),
    horaSalida: embarqueRaw.horaSalida ? embarqueRaw.horaSalida.toISOString() : null,
    horaLlegada: embarqueRaw.horaLlegada ? embarqueRaw.horaLlegada.toISOString() : null,
    estado: embarqueRaw.estado,
    tipoMoto: embarqueRaw.tipoMoto,
    baseDinero: Number(embarqueRaw.baseDinero || 0),
    dineroEntregado: Number(embarqueRaw.dineroEntregado || 0),
    obs: embarqueRaw.obs,
    trabajador,
    ruta: embarqueRaw.ruta,
    productos: embarqueRaw.productos.map((p) => ({
      producto: p.producto,
      cargadas: p.cargadas,
      devueltas: p.devueltas ?? 0,
      cambios: p.cambios ?? 0,
      rotas: p.rotas ?? 0,
    })),
    deudas: deudasRaw.map((d) => ({
      id: d.id,
      montoOriginal: Number(d.montoOriginal),
      montoPendiente: Number(d.montoPendiente),
      tipo: d.tipo,
      descripcion: d.descripcion,
    })),
    responsibilityCases: casosRaw.responsibilityCases,
    casosResueltos: casosRaw.casosResueltos,
    pedidos: embarqueRaw.pedidos.map((p) => {
      const negocioInfo = p.negocioId ? negocioMap.get(p.negocioId) : undefined
      const direccionEfectiva = pickDireccionTexto({
        cliente: p.cliente,
        negocio: negocioInfo,
        overrideDireccion: p.direccionEntrega,
        overrideBarrio: p.barrioEntrega,
      })
      // Destino PROPIO del pedido (entregaLat/Lng) gana: el link del
      // cliente/negocio apuntaría a otro sitio.
      const linkDestinoPropio = mapsLinkDeCoords(p.entregaLat, p.entregaLng)
      const linkUbicacionEfectivo = linkDestinoPropio ?? (direccionEfectiva.fuente === 'negocio'
        ? negocioInfo?.linkUbicacion ?? null
        : direccionEfectiva.fuente === 'cliente'
          ? p.cliente.linkUbicacion ?? null
          : (negocioInfo?.linkUbicacion ?? p.cliente.linkUbicacion ?? null))
      return {
        id: p.id,
        numero: p.numero,
        estado: p.estado,
        estadoEntrega: p.estadoEntrega,
        estadoPago: p.estadoPago,
        origen: p.origen,
        total: Number(p.total),
        totalPagado: Number(p.totalPagado),
        saldo: Number(p.saldo),
        cPacaAguaPed: p.cPacaAguaPed,
        cPacaHieloPed: p.cPacaHieloPed,
        cBotellonFabPed: p.cBotellonFabPed,
        cBotellonDomPed: p.cBotellonDomPed,
        cBolsaAguaPed: p.cBolsaAguaPed,
        cBolsaHieloPed: p.cBolsaHieloPed,
        cPacaAguaEnt: p.cPacaAguaEnt,
        cPacaHieloEnt: p.cPacaHieloEnt,
        cBotellonFabEnt: p.cBotellonFabEnt,
        cBotellonDomEnt: p.cBotellonDomEnt,
        cBolsaAguaEnt: p.cBolsaAguaEnt,
        cBolsaHieloEnt: p.cBolsaHieloEnt,
        // #353: sin esto el panel Físico no lista ningún pedido por recoger (QA de #1313, caso G).
        recogerBotellon: p.recogerBotellon,
        items: p.items,
        negocioId: p.negocioId,
        direccionTexto: direccionEfectiva.direccion,
        barrioTexto: direccionEfectiva.barrio,
        linkUbicacionEfectivo,
        cliente: p.cliente,
      }
    }),
    ...(lectura.resumenes ? { resumenFisico: lectura.resumenes.get(id) ?? null } : {}),
    totalPacas,
    pesoKg,
    capacidadKg,
    capacidadInfo,
  }

  const trabajadores: Trabajador[] = trabajadoresRaw.map((t) => ({
    id: t.id,
    nombre: t.nombre,
    capacidadKg: Number(t.capacidadKg || 0),
    comPacaAgua: Number(t.comPacaAgua || 0),
    comPacaHielo: Number(t.comPacaHielo || 0),
    comBotellon: Number(t.comBotellon || 0),
    comRepartAgua: Number(t.comRepartAgua || 0),
    comRepartHielo: Number(t.comRepartHielo || 0),
    comRepartBotellon: Number(t.comRepartBotellon || 0),
  }))

  const rutas: Ruta[] = rutasRaw.map((r) => ({
    id: r.id,
    nombre: r.nombre,
    repartidorId: r.repartidorId,
  }))

  return (
    <EmbarqueClient
      embarque={embarque}
      trabajadores={trabajadores}
      rutas={rutas}
      userRole={session.user?.role}
      userId={session.user?.id}
    />
  )
}
