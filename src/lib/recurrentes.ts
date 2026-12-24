import { negocioIdParaFactura } from '@/lib/factura-identidad-comercial'
import { prisma } from "@/lib/prisma";
import { asegurarIntentoRecurrentes, leerReciboRecurrente, type ObjetivoRecurrente } from "./recurrentes-intento";
import { getNextNumero } from "@/lib/sequence";
import { resolverPreciosPedido, type Canal, type ProductCode } from "@/lib/pricing";
import { getDateRange } from "@/lib/dates";
import { executeSerializableWithRetry } from "@/lib/serializable";
import { hydrateProductos } from "@/lib/cliente-hydrate";
import { resolverLimiteFiados, calcularEstadoPago, puedeTransicionarEntrega } from "@/lib/pedido-utils";
import { registrarReversionPedido } from "@/lib/receivable-entry";
import { resolverEntrega } from "@/modules/pedidos/domain/services/entrega-suficiencia.service";
import { resolverCoordsDeLink } from "@/lib/geo/resolver-coords-de-link";
import { logger } from "@/lib/logger";
import { logAudit } from "@/lib/audit";
import type { Prisma } from "@prisma/client";
import { productosSinPrecio } from '@/modules/pedidos/domain/services/precio-no-resuelto.service'
import { resolverProgramacion } from '@/lib/programar-entrega'

type ProductosMap = {
  PACA_AGUA: number
  PACA_HIELO: number
  BOTELLON: number
  BOLSA_AGUA: number
  BOLSA_HIELO: number
}

// (parseProductos eliminado en Fase 2: ahora se usa hydrateProductos de @/lib/cliente-hydrate)

function formatDateISO(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date)
  result.setDate(result.getDate() + days)
  return result
}

export function calcularProxGeneracion(desde: Date, cadaNDias: number): Date {
  const result = new Date(desde)
  result.setDate(result.getDate() + cadaNDias)

  // FIX Fase 2 §3.3: bogotaDate ya viene TZ-safe (string -05:00), el
  // setHours(0,0,0,0) naive era redundante y peligroso (en Vercel UTC,
  // podría correr la fecha). Lo borramos.
  const bogotaDate = new Date(result.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) + 'T00:00:00-05:00')

  // Sunday rule: shift to Monday for all frequencies
  if (bogotaDate.getDay() === 0) {
    bogotaDate.setDate(bogotaDate.getDate() + 1)
  }

  return bogotaDate
}

/**
 * #1235 · Generación automática diaria: el cron solo genera los habituales
 * cuya fecha (día de Bogotá) es hoy o ya pasó. El preview mira hasta dos días
 * adelante para que la oficina vea lo que viene; el cron no adelanta pedidos.
 */
export function esDeHoyOAtrasada(proximaFecha: Date, hoy: Date = new Date()): boolean {
  return formatDateISO(proximaFecha) <= formatDateISO(hoy)
}

/**
 * #1235 · Antes de generar, el cron lleva a hoy las plantillas activas cuya
 * fecha ya pasó (cron caído un día, plantilla reactivada sin fecha nueva).
 * Así se genera UN pedido hoy y el ciclo sigue desde hoy, en lugar de crear
 * un pedido atrasado por cada corrida hasta alcanzar el calendario.
 * Devuelve cuántas plantillas se realinearon.
 */
export async function realinearRecurrentesAtrasadas(hoy: Date = new Date()): Promise<number> {
  const inicioDeHoy = new Date(`${formatDateISO(hoy)}T00:00:00-05:00`)
  const r = await prisma.plantillaRecurrente.updateMany({
    where: { activo: true, proxGeneracion: { lt: inicioDeHoy } },
    data: { proxGeneracion: inicioDeHoy },
  })
  return r.count
}

function productosToCantidades(p: ProductosMap, canal: string) {
  return {
    cPacaAgua: p.PACA_AGUA,
    cPacaHielo: p.PACA_HIELO,
    cBotellonFab: canal === 'PUNTO' ? p.BOTELLON : 0,
    cBotellonDom: canal === 'DOMICILIO' ? p.BOTELLON : 0,
    cBolsaAgua: p.BOLSA_AGUA,
    cBolsaHielo: p.BOLSA_HIELO,
  }
}

export function sanitizarSaltos(saltos: string[]): string[] {
  const treintaDiasAtras = formatDateISO(new Date(Date.now() - 30 * 86400000))
  const filtrados = saltos.filter(s => s >= treintaDiasAtras)
  return filtrados.slice(-365)
}

function estaEnSaltos(saltos: string[], fecha: Date): boolean {
  return saltos.includes(formatDateISO(fecha))
}

export interface PreviewRecurrente {
  recurrenteId: string
  version: string
  negocioId: string | null
  negocioNombre: string | null
  clienteId: string
  clienteNombre: string
  cadaNDias: number
  ultimaGeneracion: Date | null
  proximaFecha: Date
  horaPreferida: string | null
  clienteBloqueado: boolean
  esDomingo: boolean
  /**
   * `true` si el destino claramente NO alcanza (sin dirección escrita, sin
   * coords y sin link). Un link sin resolver no se evalúa acá (sería I/O por
   * plantilla): la generación lo resuelve y, si no sirve, la omite con motivo.
   */
  entregaInsuficiente: boolean
  pedidosPendientes: Array<{
    id: string
    numero: number
    total: number
    saldo: number
    totalPagado: number
    cPacaAguaPed: number
    cPacaHieloPed: number
    cBotellonFabPed: number
    cBotellonDomPed: number
    cBolsaAguaPed: number
    cBolsaHieloPed: number
  }>
  pedidosConDeuda: Array<{
    id: string
    numero: number
    total: number
    saldo: number
    totalPagado: number
    cPacaAguaPed: number
    cPacaHieloPed: number
    cBotellonFabPed: number
    cBotellonDomPed: number
    cBolsaAguaPed: number
    cBolsaHieloPed: number
  }>
  pedidosPagados: Array<{
    id: string
    numero: number
    total: number
    totalPagado: number
    cPacaAguaPed: number
    cPacaHieloPed: number
    cBotellonFabPed: number
    cBotellonDomPed: number
    cBolsaAguaPed: number
    cBolsaHieloPed: number
  }>
  cantidadBase: {
    cPacaAgua: number
    cPacaHielo: number
    cBotellonFab: number
    cBotellonDom: number
    cBolsaAgua: number
    cBolsaHielo: number
  }
  sugerencias: Array<{
    tipo: 'NORMAL' | 'CON_PENDIENTES' | 'SOLO_PENDIENTES' | 'APLICAR_CREDITO' | 'SALTAR'
    label: string
    descripcion: string
    totalPacas: number
    totalValor: number
    disabled?: boolean
    disabledReason?: string
  }>
  saltos: string[]
  cumpleMinimo: boolean
}

/** Motivo con el que una plantilla DOMICILIO sin destino localizable se omite. */
export const MOTIVO_ENTREGA_INSUFICIENTE = 'ENTREGA_INSUFICIENTE' as const
/** #1245: un producto de la plantilla no tiene precio; el habitual no se genera a $0 y se reintenta. */
export const MOTIVO_PRODUCTO_SIN_PRECIO = 'PRODUCTO_SIN_PRECIO' as const
/** Motivos de salto que la pantalla de habituales muestra al usuario. */
export type MotivoOmitido = typeof MOTIVO_ENTREGA_INSUFICIENTE | typeof MOTIVO_PRODUCTO_SIN_PRECIO
const MOTIVOS_OMITIDOS: ReadonlyArray<MotivoOmitido> = [MOTIVO_ENTREGA_INSUFICIENTE, MOTIVO_PRODUCTO_SIN_PRECIO]

interface FuenteDestino {
  direccion?: string | null
  barrio?: string | null
  referencia?: string | null
  linkUbicacion?: string | null
  lat?: unknown
  lng?: unknown
  geocodeOrigen?: string | null
}

/**
 * ¿El destino de la plantilla alcanza para localizar la entrega? MISMA
 * autoridad de dominio (`resolverEntrega`) que Preview/Crear/Actualizar de
 * pedidos: dirección escrita O ubicación utilizable; barrio solo o link sin
 * resolver NO bastan. Solo aplica a DOMICILIO: un PUNTO es retiro en
 * mostrador. El destino de una plantilla es su negocio (si lo tiene) o su
 * cliente — no hay destino "puntual" por plantilla.
 */
export function plantillaTieneDestinoSuficiente(
  pt: { canal: string; cliente?: FuenteDestino | null; negocio?: (FuenteDestino & { cliente?: FuenteDestino | null }) | null },
  coordsDeLink: { lat: number; lng: number } | null = null,
): boolean {
  if (pt.canal !== 'DOMICILIO') return true
  const cliente = pt.cliente ?? pt.negocio?.cliente ?? null
  const r = resolverEntrega({
    canal: 'DOMICILIO',
    cliente,
    negocio: pt.negocio ?? null,
    coordsDeLink,
  })
  return r.estado !== 'INSUFICIENTE'
}

export async function previewGeneracionRecurrentes(
  fechaReferencia: Date = new Date()
): Promise<PreviewRecurrente[]> {
  const { endDate } = getDateRange(
    formatDateISO(fechaReferencia),
    formatDateISO(fechaReferencia)
  )

  const lookaheadEnd = new Date(endDate)
  lookaheadEnd.setDate(lookaheadEnd.getDate() + 2)

  const plantillas = await prisma.plantillaRecurrente.findMany({
    where: {
      activo: true,
      proxGeneracion: { lte: lookaheadEnd },
    },
    include: { cliente: true, negocio: { include: { cliente: true } }, productos: true },
  })

  // Batch fetch all pending orders for all clients in a single query
  const clienteIds = plantillas.map(pt => pt.clienteId ?? pt.negocio?.clienteId ?? null).filter((id): id is string => id !== null)
  const pedidosPendientesTodos = await prisma.pedido.findMany({
    where: {
      clienteId: { in: clienteIds },
      estadoEntrega: 'PENDIENTE',
      origen: { not: 'RECURRENTE' },
    },
    select: {
      id: true,
      numero: true,
      total: true,
      saldo: true,
      totalPagado: true,
      clienteId: true,
      cPacaAguaPed: true,
      cPacaHieloPed: true,
      cBotellonFabPed: true,
      cBotellonDomPed: true,
      cBolsaAguaPed: true,
      cBolsaHieloPed: true,
    },
  })

  const pedidosPorCliente = new Map<string, typeof pedidosPendientesTodos>()
  for (const p of pedidosPendientesTodos) {
    const list = pedidosPorCliente.get(p.clienteId) || []
    list.push(p)
    pedidosPorCliente.set(p.clienteId, list)
  }

  const previews: PreviewRecurrente[] = []

  for (const pt of plantillas) {
    // Support negocio-only templates (migrated from clienteId)
    if (!pt.clienteId && !pt.negocioId) continue
    const effectiveClienteId: string = pt.clienteId ?? pt.negocio?.clienteId ?? ''
    if (!effectiveClienteId) continue
    // For blocked/inactive check, resolve the actual cliente
    const clienteForCheck = pt.cliente ?? pt.negocio?.cliente
    // A4: Blocked/inactive clients are visible in preview but with restricted options
    const clienteBloqueado = clienteForCheck?.bloqueado || !clienteForCheck?.activo

    const prox = pt.proxGeneracion!
    const fechaGen = new Date(prox)

    // A3: Sunday rule — show in preview with badge, don't skip
    const esDomingo = fechaGen.getDay() === 0

    const saltosSanitizados = sanitizarSaltos(pt.saltos || [])
    if (estaEnSaltos(saltosSanitizados, fechaGen)) continue

      const productos = hydrateProductos(pt.productos)
    const cantidadBase = productosToCantidades(productos, pt.canal)

    const pedidosPendientesRaw = pedidosPorCliente.get(effectiveClienteId) || []
    const pedidosPendientes = pedidosPendientesRaw.map(p => ({
      ...p,
      total: Number(p.total),
      saldo: Number(p.saldo),
      totalPagado: Number(p.totalPagado),
    }))

    // Separar pedidos pendientes en con deuda vs pagados
    const pedidosConDeuda = pedidosPendientes.filter(p => Number(p.saldo) > 0)
    const pedidosPagados = pedidosPendientes.filter(p => Number(p.saldo) === 0 && Number(p.totalPagado) > 0)

    const totalDeuda = pedidosConDeuda.reduce((sum, p) => sum + Number(p.saldo), 0)
    const totalCredito = pedidosPagados.reduce((sum, p) => sum + Number(p.totalPagado), 0)

    const totalPacasBase = Object.values(cantidadBase).reduce((a, b) => a + b, 0)

    const items: Array<{ codigo: ProductCode; cantidad: number }> = [
      { codigo: 'PACA_AGUA', cantidad: cantidadBase.cPacaAgua },
      { codigo: 'PACA_HIELO', cantidad: cantidadBase.cPacaHielo },
      { codigo: 'BOTELLON', cantidad: cantidadBase.cBotellonFab + cantidadBase.cBotellonDom },
      { codigo: 'BOLSA_AGUA', cantidad: cantidadBase.cBolsaAgua },
      { codigo: 'BOLSA_HIELO', cantidad: cantidadBase.cBolsaHielo },
    ]
    const preciosBase = await resolverPreciosPedido(items, pt.canal as Canal, effectiveClienteId, pt.negocioId)
    const valorBase = preciosBase.reduce((sum, p) => sum + p.subtotal, 0)

    const sugerencias: PreviewRecurrente['sugerencias'] = []

    if (clienteBloqueado) {
      // A4: Blocked client — only SALTAR option, don't advance date automatically
      sugerencias.push({
        tipo: 'SALTAR',
        label: 'Cliente bloqueado',
        descripcion: clienteForCheck?.bloqueado ? 'Cliente bloqueado por deuda' : 'Cliente inactivo',
        totalPacas: 0,
        totalValor: 0,
        disabled: false,
        disabledReason: undefined,
      })
    } else if (esDomingo) {
      // A3: Sunday — show in preview with badge, only SALTAR option
      const lunes = addDays(fechaGen, 1)
      sugerencias.push({
        tipo: 'SALTAR',
        label: 'Domingo → Lunes',
        descripcion: `Cae en domingo. Se pospondrá al ${formatDateISO(lunes)}`,
        totalPacas: 0,
        totalValor: 0,
        disabled: false,
        disabledReason: undefined,
      })
    } else {
      // Normal flow
      const cumpleMinimo = totalPacasBase >= 3
      sugerencias.push({
        tipo: 'NORMAL',
        label: 'Generar normal',
        descripcion: `${totalPacasBase} pacas - $${Math.round(valorBase).toLocaleString()}`,
        totalPacas: totalPacasBase,
        totalValor: valorBase,
        disabled: !cumpleMinimo,
        disabledReason: !cumpleMinimo ? 'Mínimo 3 productos por entrega' : undefined,
      })

      if (pedidosPendientes.length > 0) {
        const pacasPendientes = pedidosPendientes.reduce((sum, p) =>
          sum + p.cPacaAguaPed + p.cPacaHieloPed + p.cBotellonFabPed + p.cBotellonDomPed + p.cBolsaAguaPed + p.cBolsaHieloPed, 0
        )
        const totalPacasConPendientes = totalPacasBase + pacasPendientes
        const totalPagadoPendientes = pedidosPendientes.reduce((sum, p) => sum + Number(p.totalPagado), 0)
        const saldoPendientes = pedidosPendientes.reduce((sum, p) => sum + Number(p.saldo), 0)

        // Bloquear CON_PENDIENTES/SOLO_PENDIENTES solo si hay DEUDA real
        const disabled = pedidosConDeuda.length > 0
        const disabledReason = disabled
          ? `Pendientes con deuda: $${Math.round(totalDeuda).toLocaleString()}`
          : undefined

        const pagadoLabel = totalPagadoPendientes > 0 ? `, $${Math.round(totalPagadoPendientes).toLocaleString()} ya pagado` : ''

        sugerencias.push({
          tipo: 'CON_PENDIENTES',
          label: 'Incluir pendientes',
          descripcion: `${totalPacasConPendientes} pacas (${totalPacasBase} + ${pacasPendientes} pendientes${pagadoLabel})`,
          totalPacas: totalPacasConPendientes,
          totalValor: valorBase + saldoPendientes,
          disabled,
          disabledReason,
        })

        sugerencias.push({
          tipo: 'SOLO_PENDIENTES',
          label: 'Solo pendientes',
          descripcion: `Saltar recurrente, enviar solo ${pacasPendientes} pacas pendientes${pagadoLabel}`,
          totalPacas: pacasPendientes,
          totalValor: saldoPendientes,
          disabled,
          disabledReason,
        })

        // APLICAR_CREDITO: solo si hay pedidos pagados y NO hay deuda
        if (pedidosPagados.length > 0 && pedidosConDeuda.length === 0) {
          sugerencias.push({
            tipo: 'APLICAR_CREDITO',
            label: 'Aplicar crédito',
            descripcion: `${totalPacasBase} pacas - $${Math.round(valorBase - totalCredito).toLocaleString()} (descuento $${Math.round(totalCredito).toLocaleString()})`,
            totalPacas: totalPacasBase,
            totalValor: valorBase - totalCredito,
            disabled: false,
          })
        }
      }

      sugerencias.push({
        tipo: 'SALTAR',
        label: 'Saltar esta vez',
        descripcion: 'No generar pedido esta fecha',
        totalPacas: 0,
        totalValor: 0,
      })
    }

    previews.push({
      recurrenteId: pt.id,
      version: pt.updatedAt.toISOString(),
      negocioId: pt.negocioId,
      negocioNombre: pt.negocio?.nombre ?? null,
      clienteId: effectiveClienteId,
      clienteNombre: clienteForCheck?.nombre ?? 'Sin nombre',
      cadaNDias: pt.cadaNDias,
      ultimaGeneracion: pt.ultimaGeneracion,
      proximaFecha: fechaGen,
      horaPreferida: pt.horaPreferida,
      clienteBloqueado,
      esDomingo,
      entregaInsuficiente:
        pt.canal === 'DOMICILIO' &&
        !plantillaTieneDestinoSuficiente(pt, null) &&
        !(pt.negocio?.linkUbicacion ?? pt.cliente?.linkUbicacion ?? pt.negocio?.cliente?.linkUbicacion),
      pedidosPendientes,
      pedidosConDeuda,
      pedidosPagados,
      cantidadBase,
      sugerencias,
      saltos: saltosSanitizados,
      cumpleMinimo: totalPacasBase >= 3,
    })
  }

  return previews
}


export interface DecisionGeneracion {
  recurrenteId: string
  decision: 'NORMAL' | 'CON_PENDIENTES' | 'SOLO_PENDIENTES' | 'APLICAR_CREDITO' | 'SALTAR'
  proximaFecha?: string
  version?: string
}

/**
 * Quién dispara la generación (plan de integridad v1.2 §5.E). El cron usa el
 * usuario técnico `system@bambu.local`; el Hub, el usuario de la sesión. Una
 * acción del cron nunca se atribuye a una persona.
 */
export interface ActorGeneracion {
  usuarioId: string
  proceso: 'cron' | 'hub'
}

type ResultadoGeneracion = 'GENERADO' | `SALTADO:${string}` | 'ERROR'

async function auditarGeneracion(
  client: { historial: Prisma.HistorialDelegate },
  actor: ActorGeneracion,
  datos: {
    plantillaId: string
    prox: Date | null
    decision: DecisionGeneracion['decision']
    resultado: ResultadoGeneracion
    recurrenteBatchId: string | null
    pedidoId?: string
    numero?: number
    error?: string
  },
) {
  await logAudit(
    {
      entidad: 'PlantillaRecurrente',
      registroId: datos.plantillaId,
      accion: 'GENERACION',
      datos: { ...datos, prox: datos.prox ? formatDateISO(datos.prox) : null, proceso: actor.proceso },
      usuarioId: actor.usuarioId,
    },
    client,
  )
}

export async function generarPedidosRecurrentes(
  decisiones: DecisionGeneracion[],
  _fechaReferencia: Date = new Date(),
  options: { recurrenteBatchId?: string; actor: ActorGeneracion; onCreado?: (pedido: { id: string; numero: number }) => void | Promise<void> },
) {
  const { actor } = options
  const recurrenteBatchId = options.recurrenteBatchId ?? null
  // FIX F-N14 / #515: un pedido existente no demuestra que TODO el lote
  // terminó. El intento conserva selección y objetivos originales; cada
  // recibo se comprueba dentro de la transacción de su recurrencia.
  const intento = options.recurrenteBatchId
    ? await asegurarIntentoRecurrentes(options.recurrenteBatchId, actor, decisiones)
    : null
  const objetivos: Record<string, ObjetivoRecurrente> = intento?.objetivos ?? Object.fromEntries(
    (await prisma.plantillaRecurrente.findMany({
      where: { id: { in: decisiones.map(d => d.recurrenteId) } },
      select: { id: true, proxGeneracion: true, updatedAt: true },
    })).map(p => [p.id, { prox: p.proxGeneracion?.toISOString() ?? null, version: p.updatedAt?.toISOString() ?? '' }]),
  )
  const nuevos: Array<{ id: string; numero: number; tipo: string }> = []
  let recuperados = 0

  // FIX H-12 (F-15): ordenar por recurrenteId antes de iterar.
  // Garantiza que admin y cron procesen las plantillas en el mismo orden,
  // eliminando deadlocks cíclicos (A→B vs B→A).
  const decisionesOrdenadas = [...decisiones].sort((a, b) =>
    a.recurrenteId.localeCompare(b.recurrenteId),
  )

  const generados: Array<{ id: string; numero: number; tipo: string }> = []
  const saltados: string[] = []
  // Plantillas que NO se generaron por falta de destino localizable: se
  // reportan con motivo (no se pierden en `saltados`) y NO se avanza su
  // calendario — se reintentan cuando se corrija el destino.
  const omitidos: Array<{ recurrenteId: string; motivo: MotivoOmitido }> = []

  for (const decision of decisionesOrdenadas) {
    // I/O de red (expandir un link corto de Maps) FUERA de la transacción
    // Serializable: solo si el destino no tiene coords almacenadas.
    const coordsDeLink = await prefetchCoordsDeLinkPlantilla(decision.recurrenteId)

    // FIX H-12 (F-α a F-14): toda la lógica de una plantilla corre dentro
    // de una transacción Serializable con retry en P2034. Esto previene:
    //   - LOST UPDATE en plantillaRecurrente.ultimaGeneracion / proxGeneracion
    //   - LOST UPDATE en array `saltos` (PostgreSQL SSI tracking detecta el conflicto)
    //   - Race en getNextNumero (Pedido.numero unique constraint, SSI valida)
    // El inner $transaction legacy fue removido; ahora la outer tx es la única
    // necesaria.
    type ResultadoTx =
      | { skipped: true; motivo?: MotivoOmitido; replayed?: boolean }
      | { skipped: false; creado: { id: string; numero: number }; replayed?: boolean }
    let result: ResultadoTx
    try {
    result = await executeSerializableWithRetry<ResultadoTx>(async (tx) => {
      // Auditoría de un salto (§5.E): misma transacción que el cambio de calendario.
      const saltar = async (motivo: string, prox: Date | null) => {
        await auditarGeneracion(tx, actor, {
          plantillaId: decision.recurrenteId,
          prox,
          decision: decision.decision,
          resultado: `SALTADO:${motivo}`,
          recurrenteBatchId,
        })
        return { skipped: true as const }
      }
      if (recurrenteBatchId) {
        const recibo = await leerReciboRecurrente(tx, recurrenteBatchId, decision.recurrenteId)
        if (recibo) {
          if (recibo.resultado === 'GENERADO') return { skipped: false, creado: { id: recibo.pedidoId!, numero: recibo.numero! }, replayed: true }
          const motivoRecibo = MOTIVOS_OMITIDOS.find((m) => recibo.resultado === `SALTADO:${m}`)
          return { skipped: true, replayed: true, ...(motivoRecibo && { motivo: motivoRecibo }) }
        }
      }
      // 1. findUnique plantilla
      const pt = await tx.plantillaRecurrente.findUnique({
        where: { id: decision.recurrenteId },
        include: { cliente: true, negocio: { include: { cliente: true } }, productos: true },
      })
      const objetivo = objetivos[decision.recurrenteId]
      if (!pt || !pt.activo) return saltar('INACTIVA_O_AUSENTE', objetivo?.prox ? new Date(objetivo.prox) : null)
      // Un retry SSI conserva el objetivo leído ANTES del loop. No genera
      // el siguiente ciclo porque otra confirmación ya avanzó el calendario.
      if (!objetivo?.prox || pt.proxGeneracion?.toISOString() !== objetivo.prox ||
          (objetivo.version && pt.updatedAt?.toISOString() !== objetivo.version) ||
          (decision.proximaFecha && decision.proximaFecha !== objetivo.prox) ||
          (decision.version && decision.version !== objetivo.version)) {
        return saltar('CAMBIO_DESDE_REVISION', objetivo?.prox ? new Date(objetivo.prox) : null)
      }

      // FIX F-N17 (hallazgo 6 parte 2): dedup admin-vs-cron sin offlineId.
      // Después de un P2034 retry (causado por SSI detectando conflicto con
      // otra tx que ya generó esta plantilla), la segunda tx lee el
      // `ultimaGeneracion` actualizado. Si ya se generó para esta fecha
      // (`prox`), skip sin crear otro pedido.
      //
      // Antes: este check no existía. Después del retry, la segunda tx
      // creaba OTRO pedido con los mismos datos → doble pedido, doble
      // factura, doble cobro (uno del admin, otro del cron, o dos admins
      // con diferentes offlineIds).
      //
      // El check es DENTRO de la tx para garantizar que la lectura es
      // fresca. PostgreSQL SSI + el row lock del Serializable garantizan
      // que si otra tx committeó la generación, esta tx ve el update.
      if (pt.ultimaGeneracion && pt.proxGeneracion) {
        // Si ultimaGeneracion >= prox (la fecha objetivo de esta generación),
        // significa que otra tx ya generó.
        if (pt.ultimaGeneracion.getTime() >= pt.proxGeneracion.getTime()) {
          return { skipped: true }
        }
      }
      // Support negocio-only templates (migrated from clienteId)
      if (!pt.clienteId && !pt.negocioId) return saltar('SIN_CLIENTE', pt.proxGeneracion)
      const effectiveClienteId: string = pt.clienteId ?? pt.negocio?.clienteId ?? ''
      if (!effectiveClienteId) return saltar('SIN_CLIENTE', pt.proxGeneracion)
      const clienteForCheck = pt.cliente ?? pt.negocio?.cliente
      if (!clienteForCheck) return saltar('SIN_CLIENTE', pt.proxGeneracion)

      // 2. Auto-fix Sunday: if proxGeneracion lands on Sunday, shift to Monday
      const prox = pt.proxGeneracion!
      if (prox.getDay() === 0) {
        const lunes = calcularProxGeneracion(prox, 1)
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: { proxGeneracion: lunes },
        })
        return saltar('DOMINGO_REPROGRAMADO', prox)
      }

      // 3. Cliente bloqueado o inactivo
      if (clienteForCheck.bloqueado || !clienteForCheck.activo) {
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: {
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('CLIENTE_BLOQUEADO_O_INACTIVO', prox)
      }

      // 4. Verificar limite de fiados.
      // FIX C-FIADOS-1: solo pedidos ENTREGADOS con saldo > 0 cuentan y se
      // respeta la config global LIMITE_PEDIDOS_FIADOS_DEFAULT.
      const limiteConfig = await tx.config.findUnique({
        where: { clave: 'LIMITE_PEDIDOS_FIADOS_DEFAULT' },
        select: { valor: true },
      })
      const limite = resolverLimiteFiados(
        { limitePedidosFiados: clienteForCheck.limitePedidosFiados ?? null },
        limiteConfig?.valor ?? null,
      )

      const pedidosPendientesCount = await tx.pedido.count({
        where: {
          clienteId: effectiveClienteId,
          estadoEntrega: 'ENTREGADO',
          saldo: { gt: 0 },
          estadoPago: { notIn: ['PAGADO', 'ANTICIPADO', 'ANULADO'] },
        },
      })

      if (pedidosPendientesCount >= limite) {
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: {
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('LIMITE_FIADOS', prox)
      }

      // 5. SALTAR: añadir fecha a saltos y avanzar
      if (decision.decision === 'SALTAR') {
        const saltosActualizados = sanitizarSaltos([
          ...(pt.saltos || []),
          formatDateISO(prox),
        ])
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: {
            saltos: saltosActualizados,
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('DECISION_SALTAR', prox)
      }

      // 6. Productos y validaciones
    const productos = hydrateProductos(pt.productos)
      let cantidades = productosToCantidades(productos, pt.canal)

      if (decision.decision === 'SOLO_PENDIENTES' || decision.decision === 'APLICAR_CREDITO') {
        cantidades = { cPacaAgua: 0, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0 }
      }

      const pedidosPendientes = decision.decision === 'CON_PENDIENTES' || decision.decision === 'SOLO_PENDIENTES' || decision.decision === 'APLICAR_CREDITO'
        ? await tx.pedido.findMany({
            where: {
              clienteId: effectiveClienteId,
              estadoEntrega: 'PENDIENTE',
              origen: { not: 'RECURRENTE' },
            },
            // FIX F-4: usar `select` para no cargar columnas innecesarias
            select: {
              id: true, numero: true, total: true, saldo: true, totalPagado: true,
              // F3 parte 2: se valida la transición antes de cancelar.
              estadoEntrega: true,
              cPacaAguaPed: true, cPacaHieloPed: true, cBotellonFabPed: true,
              cBotellonDomPed: true, cBolsaAguaPed: true, cBolsaHieloPed: true,
            },
          })
        : []

      const pedidosConDeuda = pedidosPendientes.filter(p => Number(p.saldo) > 0)
      const pedidosPagados = pedidosPendientes.filter(p => Number(p.saldo) === 0 && Number(p.totalPagado) > 0)

      // Block CON_PENDIENTES/SOLO_PENDIENTES if any pending order has debt
      if ((decision.decision === 'CON_PENDIENTES' || decision.decision === 'SOLO_PENDIENTES') && pedidosConDeuda.length > 0) {
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: {
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('PENDIENTES_CON_DEUDA', prox)
      }

      // Block APLICAR_CREDITO if there is debt or no paid orders
      if (decision.decision === 'APLICAR_CREDITO' && (pedidosConDeuda.length > 0 || pedidosPagados.length === 0)) {
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          data: {
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('CREDITO_NO_APLICABLE', prox)
      }

      if (decision.decision === 'CON_PENDIENTES' || decision.decision === 'SOLO_PENDIENTES') {
        for (const p of pedidosPendientes) {
          cantidades.cPacaAgua += p.cPacaAguaPed
          cantidades.cPacaHielo += p.cPacaHieloPed
          cantidades.cBotellonFab += p.cBotellonFabPed
          cantidades.cBotellonDom += p.cBotellonDomPed
          cantidades.cBolsaAgua += p.cBolsaAguaPed
          cantidades.cBolsaHielo += p.cBolsaHieloPed
        }
      }

      // APLICAR_CREDITO: sumar solo los pedidos pagados
      if (decision.decision === 'APLICAR_CREDITO') {
        for (const p of pedidosPagados) {
          cantidades.cPacaAgua += p.cPacaAguaPed
          cantidades.cPacaHielo += p.cPacaHieloPed
          cantidades.cBotellonFab += p.cBotellonFabPed
          cantidades.cBotellonDom += p.cBotellonDomPed
          cantidades.cBolsaAgua += p.cBolsaAguaPed
          cantidades.cBolsaHielo += p.cBolsaHieloPed
        }
      }

      const totalPacas = Object.values(cantidades).reduce((a, b) => a + b, 0)
      if (totalPacas < 3) {
        await tx.plantillaRecurrente.update({
          where: { id: pt.id },
          // FIX F-1: usar `prox` consistente con el resto del flujo
          data: {
            ultimaGeneracion: prox,
            proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
          },
        })
        return saltar('MINIMO_PACAS', prox)
      }

      // Suficiencia del destino — ANTES de cualquier efecto (cancelación de
      // pedidos prepagados, crédito, pedido, factura). Si no hay destino
      // localizable no se genera NADA y no se toca el calendario.
      if (!plantillaTieneDestinoSuficiente(pt, coordsDeLink)) {
        // Se audita en cada intento: el calendario no avanza y la plantilla se
        // reintenta hasta que se corrija el destino.
        await saltar(MOTIVO_ENTREGA_INSUFICIENTE, prox)
        return { skipped: true as const, motivo: MOTIVO_ENTREGA_INSUFICIENTE }
      }

      const items: Array<{ codigo: ProductCode; cantidad: number }> = [
        { codigo: 'PACA_AGUA', cantidad: cantidades.cPacaAgua },
        { codigo: 'PACA_HIELO', cantidad: cantidades.cPacaHielo },
        { codigo: 'BOTELLON', cantidad: cantidades.cBotellonFab + cantidades.cBotellonDom },
        { codigo: 'BOLSA_AGUA', cantidad: cantidades.cBolsaAgua },
        { codigo: 'BOLSA_HIELO', cantidad: cantidades.cBolsaHielo },
      ]

      const preciosResueltos = await resolverPreciosPedido(
        items,
        pt.canal as Canal,
        effectiveClienteId,
        pt.negocioId,
      )

      // #1245: ANTES de cualquier efecto. Un producto sin precio no se cobra a $0: se audita el
      // salto, el calendario no avanza y la plantilla se reintenta cuando el producto tenga precio.
      if (productosSinPrecio(preciosResueltos).length > 0) {
        await saltar(MOTIVO_PRODUCTO_SIN_PRECIO, prox)
        return { skipped: true as const, motivo: MOTIVO_PRODUCTO_SIN_PRECIO }
      }

      const precioMap: Record<string, number> = {}
      const precioOrigenMap: Record<string, string> = {}
      for (const pr of preciosResueltos) {
        precioMap[pr.codigo] = pr.precio
        precioOrigenMap[pr.codigo] = pr.origen
      }

      const total = preciosResueltos.reduce((sum, pr) => sum + pr.subtotal, 0)

      // F-A (docs/pedidos/AUDITORIA_REGRESION_POST_PR2_...md): APLICAR_CREDITO
      // NO fabrica una entrega. Los pedidos prepagados que se consolidan se
      // CANCELAN (nunca se entregaron físicamente — su mercancía se refunde en
      // el pedido nuevo) y su dinero se traspasa por una operación monetaria
      // explícita y auditable: NotaCredito + `Cliente.saldoFavor`, el mismo
      // ciclo de crédito que usan CancelarPedidoUseCase (#162) y
      // CrearPedidoUseCase (#159). Antes: `estadoEntrega = ENTREGADO` +
      // `cantEntrega = cantPedido` + `totalPagado` copiado sin `Pago` ni NC →
      // entrega inexistente, doble conteo de producto en el cierre de día, y
      // el dinero representado dos veces.
      let creditoParqueado = 0
      if (decision.decision === 'APLICAR_CREDITO') {
        for (const p of pedidosPagados) {
          const prepagado = Number(p.totalPagado)

          // F3 parte 2: validar la transición contra la máquina de estados
          // canónica antes del write crudo (defensa en profundidad; la tx
          // Serializable + el `where estadoEntrega: 'PENDIENTE'` ya lo
          // garantizan, pero ningún `tx.pedido.update` debe transicionar sin
          // pasar por acá).
          if (!puedeTransicionarEntrega(p.estadoEntrega, 'CANCELADO')) {
            throw new Error(
              `Transición inválida al consolidar recurrente: pedido #${p.numero} en ${p.estadoEntrega} → CANCELADO`,
            )
          }

          // Cancelar el pedido viejo (PENDIENTE -> CANCELADO, transición
          // válida). Los items NO se tocan: cantEntrega queda en 0.
          await tx.pedido.update({
            where: { id: p.id },
            data: {
              estadoEntrega: 'CANCELADO',
              estado: 'CANCELADO',
              estadoPago: 'ANULADO',
              total: 0,
              totalPagado: 0,
              saldo: 0,
            },
          })

          // Paridad con CancelarPedidoUseCase: compensar la proyección de
          // cartera (no-op si el pedido no tenía ReceivableEntry).
          await registrarReversionPedido(tx, {
            pedidoId: p.id,
            clienteId: effectiveClienteId,
            saldoResultante: 0,
          })

          // Anular la factura del pedido viejo.
          await tx.factura.updateMany({
            where: { pedidoId: p.id },
            data: { estado: 'ANULADA', saldo: 0 },
          })

          if (prepagado > 0) {
            const ncNum = await getNextNumero(tx, { model: 'notaCredito', field: 'numero' })
            await tx.notaCredito.create({
              data: {
                numero: `NC-${ncNum.toString().padStart(5, '0')}`,
                pedidoId: p.id,
                monto: prepagado,
                motivo: `Consolidado en pedido recurrente — crédito de $${prepagado.toLocaleString()} traspasado a saldo a favor`,
              },
            })
            // Parquear el prepago como crédito del cliente.
            await tx.cliente.update({
              where: { id: effectiveClienteId },
              data: { saldoFavor: { increment: prepagado } },
            })
            creditoParqueado += prepagado
          }
        }
      }

      // Consumir el crédito recién parqueado contra el pedido nuevo (idéntico
      // patrón a CrearPedidoUseCase:196-203). El excedente — antes descartado
      // por `Math.min` — queda disponible en `saldoFavor`.
      const totalCredito = Math.min(creditoParqueado, total)
      if (totalCredito > 0) {
        await tx.cliente.update({
          where: { id: effectiveClienteId },
          data: { saldoFavor: { decrement: totalCredito } },
        })
      }

      // #1329: la hora del habitual usa la MISMA programación que el pedido
      // normal. Una generación manual anticipada conserva el día del ciclo;
      // una atrasada se programa para hoy. Sin hora no cambia el comportamiento.
      const hoyBogota = formatDateISO(new Date())
      const diaCiclo = formatDateISO(prox)
      const programacion: ReturnType<typeof resolverProgramacion> = pt.horaPreferida
        ? resolverProgramacion(diaCiclo < hoyBogota ? hoyBogota : diaCiclo, pt.horaPreferida, hoyBogota)
        : {}
      // Un dato legado no válido no debe inventar una hora ni detener el cron.
      if (programacion.error) logger.warn({ recurrenteId: pt.id }, 'Habitual con hora preferida inválida')

      // 7. Crear pedido (dentro de la tx Serializable).
      // Misma secuencia atómica que CrearPedidoUseCase y el resto de writers
      // (desde #401 también es el DEFAULT de la columna).
      const numero = await getNextNumero(tx, { model: 'pedido' })
      const creado = await tx.pedido.create({
        data: {
          numero,
          clienteId: effectiveClienteId,
          negocioId: pt.negocioId,
          canal: pt.canal,
          origen: 'RECURRENTE',
          estadoEntrega: 'PENDIENTE',
          // G5.1: proyección desde el estado real. Con crédito aplicado y
          // entrega pendiente → ANTICIPADO (pagado completo) o PARCIAL.
          estadoPago: calcularEstadoPago(total, totalCredito, 'PENDIENTE'),
          recurrenteBatchId,
          createdById: actor.usuarioId,
          cPacaAguaPed: cantidades.cPacaAgua,
          cPacaHieloPed: cantidades.cPacaHielo,
          cBotellonFabPed: cantidades.cBotellonFab,
          cBotellonDomPed: cantidades.cBotellonDom,
          cBolsaAguaPed: cantidades.cBolsaAgua,
          cBolsaHieloPed: cantidades.cBolsaHielo,
          precioPacaAgua: precioMap['PACA_AGUA'] || 0,
          precioPacaHielo: precioMap['PACA_HIELO'] || 0,
          precioBotellonFab: pt.canal === 'PUNTO' ? (precioMap['BOTELLON'] || 0) : 0,
          precioBotellonDom: pt.canal === 'DOMICILIO' ? (precioMap['BOTELLON'] || 0) : 0,
          precioBolsaAgua: precioMap['BOLSA_AGUA'] || 0,
          precioBolsaHielo: precioMap['BOLSA_HIELO'] || 0,
          total,
          saldo: total - totalCredito,
          totalPagado: totalCredito,
          obs: totalCredito > 0
            ? `Crédito de $${totalCredito.toLocaleString()} (saldo a favor) aplicado; pedidos consolidados y cancelados: ${pedidosPagados.map(p => '#' + p.numero).join(', ')}`
            : undefined,
          idOrigen: pt.id,
          horaPreferida: pt.horaPreferida,
          ...(programacion.fechaEntrega ? {
            fechaEntrega: new Date(programacion.fechaEntrega),
            entregaNoAntesDe: programacion.entregaNoAntesDe,
          } : {}),
          items: {
            create: items
              .filter(item => item.cantidad > 0)
              .map(item => ({
                producto: item.codigo,
                cantPedido: item.cantidad,
                cantEntrega: 0,
                precio: precioMap[item.codigo] || 0,
                subtotal: (precioMap[item.codigo] || 0) * item.cantidad,
                precioOrigen: precioOrigenMap[item.codigo] || 'base',
              }))
          },
        },
      })

      // 8. Crear factura
      const facturaNum = await getNextNumero(tx, { model: 'factura', field: 'numero' })

      await tx.factura.create({
        data: {
          numero: `FAC-${facturaNum.toString().padStart(5, "0")}`,
          clienteId: effectiveClienteId,
          negocioId: negocioIdParaFactura(effectiveClienteId, { ...creado, negocio: pt.negocio }),
          pedidoId: creado.id,
          subtotal: total,
          total,
          montoPagado: totalCredito,
          saldo: total - totalCredito,
          estado: totalCredito >= total ? 'PAGADA' : (totalCredito > 0 ? 'PARCIAL' : 'EMITIDA'),
        },
      })

      // 9. Update plantilla (avanzar fechas)
      await tx.plantillaRecurrente.update({
        where: { id: pt.id },
        data: {
          ultimaGeneracion: prox,
          proxGeneracion: calcularProxGeneracion(prox, pt.cadaNDias),
        },
      })

      // 10. NC para pedidos consolidados
      if (decision.decision === 'CON_PENDIENTES' || decision.decision === 'SOLO_PENDIENTES') {
        for (const p of pedidosPendientes) {
          // F3 parte 2: validar la transición antes del write crudo (ver nota
          // en la rama APLICAR_CREDITO).
          if (!puedeTransicionarEntrega(p.estadoEntrega, 'CANCELADO')) {
            throw new Error(
              `Transición inválida al consolidar recurrente: pedido #${p.numero} en ${p.estadoEntrega} → CANCELADO`,
            )
          }

          await tx.pedido.update({
            where: { id: p.id },
            // FIX F-7: estado legacy se mantiene redundante con estadoEntrega
            // (issue conocido schema, ver AGENTS.md F5.x)
            data: {
              estadoEntrega: 'CANCELADO',
              estado: 'CANCELADO',
            },
          })

          const ncNumero = await getNextNumero(tx, { model: 'notaCredito', field: 'numero' })

          await tx.notaCredito.create({
            data: {
              numero: `NC-${ncNumero.toString().padStart(5, '0')}`,
              pedidoId: p.id,
              monto: p.saldo,
              motivo: `Consolidado en pedido recurrente #${creado.numero}`,
            },
          })
        }
      }

      // (F-A) La consolidación de APLICAR_CREDITO se hace ANTES de crear el
      // pedido nuevo — cancelar prepagos + NC + saldoFavor. Ya no se marca
      // ENTREGADO ningún pedido acá.

      // 11. Auditoría (§5.E) en la misma transacción: la generación y el
      // CREATE del pedido, con el mismo actor.
      await auditarGeneracion(tx, actor, {
        plantillaId: pt.id,
        prox,
        decision: decision.decision,
        resultado: 'GENERADO',
        recurrenteBatchId,
        pedidoId: creado.id,
        numero: creado.numero,
      })
      await logAudit(
        {
          entidad: 'Pedido',
          registroId: creado.id,
          accion: 'CREATE',
          datos: { numero: creado.numero, origen: 'RECURRENTE', plantillaId: pt.id, total, proceso: actor.proceso },
          usuarioId: actor.usuarioId,
        },
        tx,
      )

      return { skipped: false as const, creado }
    }, `generarPedidosRecurrentes:${decision.recurrenteId}`)
    } catch (error) {
      // La transacción ya se revirtió: el ERROR se audita aparte (§5.E).
      try {
        const pt = await prisma.plantillaRecurrente.findUnique({
          where: { id: decision.recurrenteId },
          select: { proxGeneracion: true },
        })
        await auditarGeneracion(prisma, actor, {
          plantillaId: decision.recurrenteId,
          prox: pt?.proxGeneracion ?? null,
          decision: decision.decision,
          resultado: 'ERROR',
          recurrenteBatchId,
          error: error instanceof Error ? error.message : String(error),
        })
      } catch (auditError) {
        logger.error({ err: auditError instanceof Error ? auditError.message : 'Unknown' }, '[recurrentes] no se pudo auditar el ERROR de generación')
      }
      throw error
    }

    if (result.replayed) recuperados++
    if (result.skipped) {
      saltados.push(decision.recurrenteId)
      if (result.motivo) {
        omitidos.push({ recurrenteId: decision.recurrenteId, motivo: result.motivo })
        logger.warn(
          { recurrenteId: decision.recurrenteId, motivo: result.motivo },
          result.motivo === MOTIVO_PRODUCTO_SIN_PRECIO
            ? '[recurrentes] plantilla omitida: un producto no tiene precio configurado'
            : '[recurrentes] plantilla omitida: destino de entrega no localizable',
        )
      }
    } else {
      const generado = { id: result.creado.id, numero: result.creado.numero, tipo: decision.decision }
      generados.push(generado)
      if (!result.replayed) {
        nuevos.push(generado)
        // La transacción ya confirmó. Notificar aquí también cubre un lote
        // que falle más adelante; fallar al notificar nunca revierte el pedido.
        try { await options.onCreado?.(generado) } catch (error) {
          logger.warn({ err: error instanceof Error ? error.message : 'Unknown', pedidoId: generado.id }, '[recurrentes] no se pudo notificar el pedido confirmado')
        }
      }
    }
  }

  return { generados, saltados, omitidos, nuevos, deduped: decisiones.length > 0 && recuperados === decisiones.length }
}

/**
 * Resuelve `linkUbicacion → coords` de una plantilla DOMICILIO sin coords
 * almacenadas (best-effort, fuera de la tx). `null` si no aplica o no resuelve.
 */
async function prefetchCoordsDeLinkPlantilla(
  plantillaId: string,
): Promise<{ lat: number; lng: number } | null> {
  const pt = await prisma.plantillaRecurrente.findUnique({
    where: { id: plantillaId },
    select: {
      canal: true,
      cliente: { select: { lat: true, lng: true, linkUbicacion: true } },
      negocio: { select: { lat: true, lng: true, linkUbicacion: true, cliente: { select: { lat: true, lng: true, linkUbicacion: true } } } },
    },
  })
  if (!pt || pt.canal !== 'DOMICILIO') return null
  const cliente = pt.cliente ?? pt.negocio?.cliente ?? null
  const hayCoords = (pt.negocio?.lat != null && pt.negocio?.lng != null) || (cliente?.lat != null && cliente?.lng != null)
  if (hayCoords) return null
  const link = pt.negocio?.linkUbicacion ?? cliente?.linkUbicacion ?? null
  return link ? resolverCoordsDeLink(link) : null
}
