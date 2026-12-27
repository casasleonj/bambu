import { WHERE_TRABAJADOR_REPARTO } from '@/lib/trabajador-reparto'
import { cargarResumenCasosPendientesEmbarques } from '@/lib/embarques-casos-pendientes'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth-check'
import EmbarquesClient from './embarques-client'
import { canRevisarCasos, userCan, canVerImportesEmbarque } from '@/lib/permissions'
import type { Role } from '@/lib/constants'
import type { Prisma } from '@prisma/client'
import { leerConResumenFisico, leerRepartidoresRango } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { calcularPacasEmbarque, calcularPesoEmbarque, getCapacidadInfo, PESOS_KG } from '@/lib/embarque-capacidad'
import { getStockEstimadoHoy, getStockDisponible } from '@/lib/stock'
import { filtroJornadaEmbarque } from '@/lib/embarque-jornada'
import { rangoFechasBogota, todayStringBogota } from '@/lib/dates'

export default async function EmbarquesPage() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return null

  const session = authResult as { user?: { id?: string; role?: string } }
  const isAdmin = session.user?.role === 'ADMIN'
  const verBotellonesEnPlanta = isAdmin || session.user?.role === 'ASISTENTE'
  const puedeRevisarCasos = canRevisarCasos(session.user?.role)
  const vistaOperativa = userCan(session.user?.role as Role | undefined, 'view:embarques')

  // FIX prod-performance: limitar listado inicial a 100 embarques recientes.
  // El detalle de un embarque específico carga sus pedidos completos en su
  // propia página (/embarques/[id]).
  // FIX SSR: la vista default es "hoy" (todos los estados, incluye
  // CANCELADO) para coincidir con el cliente — "Todos" debe ser
  // consistente entre SSR y la API. No usar cache con key estático para
  // evitar datos stale entre días.
  // #746: mismo día Bogotá semiabierto que GET /api/embarques sin fechas. Con `lt` 23:59:59.999 la primera
  // carga perdía el embarque guardado en el último milisegundo de hoy.
  const hoy = todayStringBogota()
  const rango = rangoFechasBogota(hoy, hoy)!
  const where = vistaOperativa ? filtroJornadaEmbarque(rango) : { fecha: rango }

  const leerFilas = (db: Prisma.TransactionClient) => Promise.all([db.embarque.findMany({
      where,
      orderBy: [{ fecha: 'desc' }, { numeroDia: 'desc' }, { numero: 'desc' }, { id: 'desc' }],
      take: 100,
      include: {
        trabajador: true,
        ruta: { select: { id: true, nombre: true } },
        pedidos: {
          select: {
            id: true,
            origen: true,
            estadoEntrega: true,
            cPacaAguaPed: true,
            cPacaHieloPed: true,
            cBotellonFabPed: true,
            cBotellonDomPed: true,
            cBolsaAguaPed: true,
            cBolsaHieloPed: true,
            items: { select: { producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } },
          },
        },
        productos: true,
        // Command Center (Fase 3): misma "fila de actividad" que el GET /api/embarques.
        _count: {
          select: {
            pedidos: true,
            movimientos: true,
            recoveries: true,
            sustituciones: true,
            responsibilityCases: true,
          },
        },
      },
    }), db.embarque.count({ where }), vistaOperativa ? leerRepartidoresRango(db, where) : Promise.resolve([])])
  const [lectura, trabajadores, rutas, stockEstimado, stockDisponible] = await Promise.all([
    vistaOperativa
      ? leerConResumenFisico(prisma, leerFilas, ([filas]) => filas.map(e => e.id), canVerImportesEmbarque(session.user?.role))
      : leerFilas(prisma).then(value => ({ value, resumenes: null })),
    prisma.trabajador.findMany({
      where: WHERE_TRABAJADOR_REPARTO,
    }),
    prisma.ruta.findMany(),
    getStockEstimadoHoy(),
    getStockDisponible(),
  ])

  const [embarques, total, repartidoresRango] = lectura.value
  const casosPendientes = await cargarResumenCasosPendientesEmbarques(prisma, embarques.map(e => e.id), session.user?.role)

  const totalStockAguaHielo = (stockDisponible.stock.PACA_AGUA || 0) + (stockDisponible.stock.PACA_HIELO || 0)
  const stockBajo = totalStockAguaHielo < 50

  const initialData = JSON.parse(JSON.stringify({
    embarques: embarques.map(e => {
      const totalPacas = e.productos?.reduce((sum, p) => sum + p.cargadas, 0) ?? calcularPacasEmbarque(e.pedidos)
      const pesoKg = e.productos
        ? (
            (e.productos.find(p => p.producto === 'PACA_AGUA')?.cargadas || 0) * PESOS_KG.PACA_AGUA +
            (e.productos.find(p => p.producto === 'PACA_HIELO')?.cargadas || 0) * PESOS_KG.PACA_HIELO +
            (e.productos.find(p => p.producto === 'BOTELLON')?.cargadas || 0) * PESOS_KG.BOTELLON +
            (e.productos.find(p => p.producto === 'BOLSA_AGUA')?.cargadas || 0) * PESOS_KG.BOLSA_AGUA +
            (e.productos.find(p => p.producto === 'BOLSA_HIELO')?.cargadas || 0) * PESOS_KG.BOLSA_HIELO
          )
        : calcularPesoEmbarque(e.pedidos)
      const capacidadKg = e.trabajador.capacidadKg || 500
      const capacidadInfo = getCapacidadInfo(totalPacas, pesoKg, capacidadKg)

      return {
        ...e,
        casosPendientes: casosPendientes.get(e.id),
        ...(lectura.resumenes ? { resumenFisico: lectura.resumenes.get(e.id) ?? null } : {}),
        totalPacas,
        pesoKg,
        capacidadKg,
        capacidadInfo,
        baseDinero: Number(e.baseDinero || 0),
      }
    }),
    total,
    repartidoresRango,
    trabajadores,
    rutas,
    stockEstimado,
    stockBajo,
  }))

  return <EmbarquesClient initialData={initialData} isAdmin={isAdmin} verBotellonesEnPlanta={verBotellonesEnPlanta} puedeRevisarCasos={puedeRevisarCasos} />
}
