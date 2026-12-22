import type { Prisma } from '@prisma/client'
import { dondeParticipa, partesDe, SELECT_PRODUCCION_REPARTO } from '@/lib/equipo-produccion'
import { dayInBogota, dateRangeForDay } from './date-helpers'
import { endOfDayBogota } from './dates'
import { whereFechaPagoComision } from './comision-pagada'
import { calcularComisionRepartidor, tarifasRepartidor } from './comision-repartidor'
import { agruparHistorialComisiones, claveJornadaComision, resumirPagosComision, type PagoHistorialComision } from './nomina-historial-comisiones-calculo'

import { interpretarEvidenciaComision } from './comision-evidencia'

const LIMITE_PAGOS = 10_000
export class HistorialComisionLimiteError extends Error {}
type Tx = Prisma.TransactionClient
type Grupo = Pick<PagoHistorialComision, 'trabajadorId' | 'fechaTrabajo' | 'concepto'>
export interface FiltroHistorial {
  desde: string
  hasta: string
  porFecha: 'TRABAJO' | 'PAGO'
  trabajadorId?: string
  concepto?: string
  pagina: number
  tamano: number
}

async function leerPagos(tx: Tx, where: Prisma.PagoComisionRepartidorWhereInput, conObservacion = false): Promise<PagoHistorialComision[]> {
  const filas = await tx.pagoComisionRepartidor.findMany({
    where, take: LIMITE_PAGOS + 1, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      trabajador: { select: { nombre: true } },
      pagadoPor: { select: { nombre: true, username: true } },
      correcciones: { orderBy: [{ corregidoAt: 'desc' }, { id: 'desc' }], take: 1,
        include: { corregidoPor: { select: { nombre: true, username: true } } } },
    },
  })
  if (filas.length > LIMITE_PAGOS) throw new HistorialComisionLimiteError('Reduce el rango de fechas de la consulta')
  return filas.map(p => {
    const c = p.correcciones[0]
    return {
      id: p.id, trabajadorId: p.trabajadorId, nombre: p.trabajador.nombre, concepto: p.concepto,
      fechaTrabajo: dayInBogota(p.fecha), fechaPagoReal: p.fechaPagoReal ? dayInBogota(p.fechaPagoReal) : null,
      registradoAt: p.createdAt.toISOString(), monto: Number(p.monto), metodo: p.metodo,
      registradoPor: p.pagadoPor ? p.pagadoPor.nombre || p.pagadoPor.username : null,
      correccion: c ? { anterior: c.fechaRealAnterior ? dayInBogota(c.fechaRealAnterior) : null,
        nueva: dayInBogota(c.fechaRealNueva), motivo: c.motivo, por: c.corregidoPor.nombre || c.corregidoPor.username,
        at: c.corregidoAt.toISOString() } : null,
      // #1264: la observación solo se lee en el detalle del pago; la lista paginada no carga textos.
      ...(conObservacion ? { observacion: p.observacion ?? null } : {}),
    }
  })
}

const whereJornada = (g: Grupo): Prisma.PagoComisionRepartidorWhereInput => ({
  trabajadorId: g.trabajadorId, concepto: g.concepto, fecha: dateRangeForDay(g.fechaTrabajo),
})

export interface ReferenciaHistorialComision {
  tipo: 'PEDIDO' | 'EMBARQUE' | 'PRODUCCION'
  id: string
  numero: number | null
  disponible: boolean
  href: string | null
}

/** Rótulos y existencia actuales; nunca aportan cantidades ni tarifas a la evidencia guardada. */
async function leerReferenciasEvidencia(tx: Tx, evidencias: ReturnType<typeof interpretarEvidenciaComision>[]) {
  const pedidos = new Set<string>(), embarques = new Set<string>(), producciones = new Set<string>()
  for (const { evidencia } of evidencias) {
    if (!evidencia) continue
    if (evidencia.detalle.tipo === 'PRODUCCION') {
      for (const registro of evidencia.detalle.registros) producciones.add(registro.id)
    } else for (const fuente of evidencia.detalle.fuentes) {
      ;(fuente.origen === 'SIN_EMBARQUE' ? pedidos : embarques).add(fuente.id)
      for (const pedido of fuente.pedidos ?? []) pedidos.add(pedido.id)
    }
  }
  if (pedidos.size + embarques.size + producciones.size > LIMITE_PAGOS) {
    throw new HistorialComisionLimiteError('Demasiadas fuentes en esta jornada para consultar el detalle')
  }
  const [ps, es, prs] = await Promise.all([
    pedidos.size ? tx.pedido.findMany({ where: { id: { in: [...pedidos] } }, select: { id: true, numero: true } }) : [],
    embarques.size ? tx.embarque.findMany({ where: { id: { in: [...embarques] } }, select: { id: true, numero: true } }) : [],
    producciones.size ? tx.produccion.findMany({ where: { id: { in: [...producciones] } }, select: { id: true } }) : [],
  ])
  const porPedido = new Map(ps.map(p => [p.id, p.numero]))
  const porEmbarque = new Map(es.map(e => [e.id, e.numero]))
  const porProduccion = new Set(prs.map(p => p.id))
  const resultado: ReferenciaHistorialComision[] = []
  for (const id of pedidos) resultado.push({ tipo: 'PEDIDO', id, numero: porPedido.get(id) ?? null,
    disponible: porPedido.has(id), href: porPedido.has(id) ? `/pedidos/${encodeURIComponent(id)}` : null })
  for (const id of embarques) resultado.push({ tipo: 'EMBARQUE', id, numero: porEmbarque.get(id) ?? null,
    disponible: porEmbarque.has(id), href: porEmbarque.has(id) ? `/embarques/${encodeURIComponent(id)}` : null })
  for (const id of producciones) resultado.push({ tipo: 'PRODUCCION', id, numero: null,
    disponible: porProduccion.has(id), href: null })
  return resultado
}

/** Solo pagos reales; no se suma el agregado comisionPagadaCaja de Nomina. */
export async function leerHistorialComisiones(tx: Tx, filtro: FiltroHistorial) {
  const desde = dateRangeForDay(filtro.desde).gte
  const hasta = dateRangeForDay(filtro.hasta).lt
  const pagos = await leerPagos(tx, {
    trabajadorId: filtro.trabajadorId, concepto: filtro.concepto,
    ...(filtro.porFecha === 'TRABAJO' ? { fecha: { gte: desde, lt: hasta } } : whereFechaPagoComision(desde, hasta)),
  })
  const grupos = agruparHistorialComisiones(pagos)
  const pagina = grupos.slice((filtro.pagina - 1) * filtro.tamano, filtro.pagina * filtro.tamano)
  const completos = filtro.porFecha === 'TRABAJO' ? pagina : pagina.length
    ? agruparHistorialComisiones(await leerPagos(tx, { OR: pagina.map(whereJornada) })) : []
  const porClave = new Map(completos.map(g => [claveJornadaComision(g), g.subtotalFiltro]))
  return {
    filtro, resumen: resumirPagosComision(pagos), totalJornadas: grupos.length,
    totalPaginas: Math.ceil(grupos.length / filtro.tamano),
    jornadas: pagina.map(g => ({ ...g, totalJornada: porClave.get(claveJornadaComision(g)) ?? null })),
  }
}

/** Evidencia operativa disponible ahora, nunca certificación de la tarifa o cantidad al pagar. */
export async function leerDetalleHistorialComision(tx: Tx, grupo: Grupo) {
  const pagos = await leerPagos(tx, whereJornada(grupo), true)
  if (!pagos.length) return null
  const evidencias = await tx.pagoComisionEvidencia.findMany({ where: { pagoId: { in: pagos.map(p => p.id) } } })
  const porPago = new Map(evidencias.map(e => [e.pagoId, e.datos]))
  // Cada evidencia representa una versión acumulada de la jornada. Nunca sumar sus unidades.
  const evidenciasAlRegistrar = pagos.map(p => ({
    pagoId: p.id, ...interpretarEvidenciaComision(porPago.get(p.id), p),
  }))
  // Una consulta del grupo, no una por desembolso. La lista conserva solo la última corrección.
  const correcciones = await tx.pagoComisionFechaCorreccion.findMany({
    where: { pagoId: { in: pagos.map(p => p.id) } }, take: LIMITE_PAGOS + 1,
    orderBy: [{ corregidoAt: 'asc' }, { id: 'asc' }],
    include: { corregidoPor: { select: { nombre: true, username: true } } },
  })
  if (correcciones.length > LIMITE_PAGOS) throw new HistorialComisionLimiteError('Demasiadas correcciones en esta jornada para consultar el detalle')
  const referencias = await leerReferenciasEvidencia(tx, evidenciasAlRegistrar)
  const base = { ...grupo, pagos, totalJornada: resumirPagosComision(pagos),
    evidenciaAlPagar: 'NO_VERIFICADA' as const, evidenciasAlRegistrar, referencias,
    correcciones: correcciones.map(c => ({ id: c.id, pagoId: c.pagoId,
      anterior: c.fechaRealAnterior ? dayInBogota(c.fechaRealAnterior) : null,
      nueva: dayInBogota(c.fechaRealNueva), motivo: c.motivo,
      por: c.corregidoPor.nombre || c.corregidoPor.username, at: c.corregidoAt.toISOString() })),
  }
  const rango = dateRangeForDay(grupo.fechaTrabajo)
  if (grupo.concepto === 'REPARTO') {
    const [trabajador, config] = await Promise.all([
      tx.trabajador.findUnique({ where: { id: grupo.trabajadorId } }),
      tx.config.findUnique({ where: { clave: 'COM_REPARTIDOR' } }),
    ])
    if (!trabajador) return { ...base, trabajo: null }
    const calculo = await calcularComisionRepartidor(tx, grupo.trabajadorId, rango.gte,
      endOfDayBogota(grupo.fechaTrabajo), tarifasRepartidor(trabajador, config ? Number(config.valor) : undefined),
      { detallePedidos: true })
    return { ...base, trabajo: {
      tipo: 'REPARTO' as const, evidencia: 'CALCULO_ACTUAL_NO_HISTORICO' as const,
      hayFuentes: calculo.fuentes.length > 0, calculo,
    } }
  }
  if (grupo.concepto === 'PRODUCCION') {
    // #630 F4B-2: su parte de cada registro (sellador o ayudante), no el registro completo del equipo.
    const registros = partesDe(await tx.produccion.findMany({
      where: { AND: [dondeParticipa(grupo.trabajadorId), { fecha: rango }] }, orderBy: [{ turno: 'asc' }, { id: 'asc' }],
      select: SELECT_PRODUCCION_REPARTO,
    }), grupo.trabajadorId)
    const totales = new Map<string, { producto: string; unidades: number; importeCentavos: number }>()
    const detalle = registros.map(r => ({
      id: r.produccionId, turno: r.turno, fecha: dayInBogota(r.fecha), importe: r.totalCentavos / 100,
      ...(r.companeros.length > 0 ? { equipo: { papel: r.papel, oficinaPaga: r.formaPago === 'OFICINA', companeros: r.companeros } } : {}),
      items: r.items.map(i => {
        const centavos = i.importeCentavos
        const fila = totales.get(i.producto) ?? { producto: i.producto, unidades: 0, importeCentavos: 0 }
        fila.unidades += i.unidades
        fila.importeCentavos += centavos
        totales.set(i.producto, fila)
        // Cociente aritmético del registro actual: no prueba tarifa aplicada al pago.
        return { id: i.id, producto: i.producto, unidades: i.unidades, importe: centavos / 100,
          tarifaImplicita: i.unidades > 0 && centavos % i.unidades === 0 ? centavos / i.unidades / 100 : null }
      }),
    }))
    return { ...base, trabajo: {
      tipo: 'PRODUCCION' as const, evidencia: 'REGISTRO_OPERATIVO_ACTUAL' as const, hayFuentes: detalle.length > 0,
      registros: detalle, totalRegistrado: registros.reduce((s, r) => s + r.totalCentavos, 0) / 100,
      porProducto: [...totales.values()].map(p => ({ producto: p.producto, unidades: p.unidades, importe: p.importeCentavos / 100 })),
    } }
  }
  return { ...base, trabajo: null }
}
