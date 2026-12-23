/**
 * #1325: `calcularAlertas` (usado por GET /api/pedidos/counts y la pestaña
 * Alertas) recorría todos los pedidos del año por cada pedido de hoy y
 * formateaba la fecha de Bogotá en cada vuelta. Al final del día eso bloqueaba
 * la instancia varios segundos y Pedidos se quedaba cargando.
 *
 * 1. Rendimiento: 50 pedidos hoy entre 2.500 del año deben calcularse rápido.
 * 2. Equivalencia: las reglas reescritas (1er/2do/3er pedido hoy, pedidos muy
 *    seguidos y fiado recurrente) dan exactamente las mismas alertas, en el mismo
 *    orden, que el algoritmo anterior, copiado abajo como referencia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { calcularAlertas } from '@/lib/alertas-detector'
import type { AlertaItem, PedidoBase } from '@/lib/alertas-detector'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'

const AHORA = new Date('2026-12-22T23:00:00.000Z') // 6:00 p. m. en Bogotá
const MINUTO = 60_000
const DIA = 24 * 60 * MINUTO

function pedido(i: number, clienteId: string, fecha: string, extra: Partial<PedidoBase> = {}): PedidoBase {
  return {
    id: `p-${i}`,
    numero: i,
    clienteId,
    nombreCli: `Cliente ${clienteId}`,
    telefonoCli: '3000000000',
    fecha,
    total: 10_000,
    saldo: 0,
    estadoEntrega: 'ENTREGADO',
    estadoPago: 'PAGADO',
    cPacaAguaPed: 0,
    cPacaHieloPed: 0,
    cBotellonFabPed: 0,
    cBotellonDomPed: 0,
    cBolsaAguaPed: 0,
    cBolsaHieloPed: 0,
    precioPacaAgua: 0,
    precioPacaHielo: 0,
    precioBotellonFab: 0,
    precioBotellonDom: 0,
    precioBolsaAgua: 0,
    precioBolsaHielo: 0,
    ...extra,
  }
}

/** Generador determinista (LCG) para que el caso sea reproducible. */
function aleatorio(semilla: number) {
  let s = semilla >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/** Año de pedidos con el orden de la consulta de counts (fecha desc). */
function anioDePedidos(totalAnio: number, totalHoy: number, clientes: number, semilla: number): PedidoBase[] {
  const r = aleatorio(semilla)
  const inicioHoyBogota = Date.parse('2026-12-22T05:00:00.000Z')
  const lista: PedidoBase[] = []
  for (let i = 0; i < totalAnio; i++) {
    const esHoy = i < totalHoy
    const ms = esHoy
      ? inicioHoyBogota + Math.floor(r() * (AHORA.getTime() - inicioHoyBogota))
      : inicioHoyBogota - Math.floor(r() * 364 * DIA) - 1
    const estados = ['ENTREGADO', 'PENDIENTE', 'EN_RUTA', 'NO_ENTREGADO', 'ANULADO', 'CANCELADO']
    lista.push(pedido(i, `cli-${Math.floor(r() * clientes)}`, new Date(ms).toISOString(), {
      saldo: r() < 0.3 ? 5_000 : 0,
      total: 2_000 + Math.floor(r() * 40) * 1_000,
      estadoEntrega: estados[Math.floor(r() * estados.length)],
    }))
  }
  return lista.sort((a, b) => b.fecha.localeCompare(a.fecha))
}

// ── Algoritmo anterior (referencia exacta de las reglas reescritas) ─────────
const TIPOS_REESCRITOS = new Set(['1ER_PEDIDO', '2DO_PEDIDO', '3RO_PEDIDO', 'MULTIPLES_PEDIDOS_RAPIDO', 'FIADO_REcurrente'])

function referenciaAnterior(entrada: PedidoBase[]): Map<string, AlertaItem[]> {
  const pedidos = entrada.filter((p) => p.clienteId !== CANONICAL_CONSUMIDOR_FINAL_ID)
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  const porCliente = new Map<string, AlertaItem[]>()
  pedidos.forEach((p) => {
    const alertas: AlertaItem[] = []
    const fechaColombia = p.fecha ? new Date(p.fecha).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) : ''
    if (fechaColombia === hoy) {
      const pedidosHoy = pedidos
        .filter((p2) => {
          const fecha2 = p2.fecha ? new Date(p2.fecha).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) : ''
          return p2.clienteId === p.clienteId && fecha2 === hoy
        })
        .sort((a, b) => new Date(a.fecha).getTime() - new Date(b.fecha).getTime())
      const orden = pedidosHoy.findIndex((p2) => p2.id === p.id) + 1
      if (pedidosHoy.length >= 2) {
        if (orden >= 3) alertas.push({ tipo: '3RO_PEDIDO', severidad: 'MEDIA', detalle: `${pedidosHoy.length} pedidos hoy`, fecha: p.fecha, pedidoId: p.id })
        else if (orden === 2) alertas.push({ tipo: '2DO_PEDIDO', severidad: 'BAJA', detalle: '2do pedido hoy', fecha: p.fecha, pedidoId: p.id })
        else if (orden === 1) alertas.push({ tipo: '1ER_PEDIDO', severidad: 'BAJA', detalle: '1er pedido hoy', fecha: p.fecha, pedidoId: p.id })
      }
      const horas = pedidosHoy.map((ph) => new Date(ph.fecha).getTime()).sort((a, b) => a - b)
      for (let i = 1; i < horas.length; i++) {
        const diffMin = (horas[i] - horas[i - 1]) / (1000 * 60)
        if (diffMin < 60) {
          alertas.push({ tipo: 'MULTIPLES_PEDIDOS_RAPIDO', severidad: 'MEDIA', detalle: `2 pedidos a ${Math.round(diffMin)} min de diferencia`, fecha: p.fecha, pedidoId: p.id })
          break
        }
      }
    }
    const hace7Dias = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
    const fiadosRecientes = pedidos.filter((p2) => p2.clienteId === p.clienteId && Number(p2.saldo) > 0 && p2.fecha >= hace7Dias)
    if (fiadosRecientes.length >= 2) {
      alertas.push({ tipo: 'FIADO_REcurrente', severidad: 'MEDIA', detalle: `${fiadosRecientes.length} pedidos fiados en 7 días`, fecha: p.fecha })
    }
    if (alertas.length) porCliente.set(p.clienteId, [...(porCliente.get(p.clienteId) ?? []), ...alertas])
  })
  return porCliente
}

function soloReescritas(entrada: PedidoBase[]): Map<string, AlertaItem[]> {
  const porCliente = new Map<string, AlertaItem[]>()
  for (const fila of calcularAlertas(entrada)) {
    const alertas = fila.alertas.filter((a) => TIPOS_REESCRITOS.has(a.tipo))
    if (alertas.length) porCliente.set(fila.clienteId, alertas)
  }
  return porCliente
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(AHORA)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('#1325 calcularAlertas: rendimiento con muchos pedidos hoy', () => {
  it('50 pedidos hoy entre 2.500 del año se calculan en menos de 1,5 s', () => {
    const pedidos = anioDePedidos(2_500, 50, 400, 1325)
    const inicio = performance.now()
    const filas = calcularAlertas(pedidos)
    const ms = performance.now() - inicio
    expect(filas.length).toBeGreaterThan(0)
    // Antes: ~9 s en un portátil (125 mil formateos de fecha con zona horaria).
    expect(ms).toBeLessThan(1_500)
  })
})

describe('#1325 calcularAlertas: mismas alertas que el algoritmo anterior', () => {
  it('año aleatorio con muchos clientes repetidos hoy', () => {
    // Tamaño moderado: la referencia conserva el costo cuadrático anterior.
    const pedidos = anioDePedidos(300, 40, 12, 7)
    expect(soloReescritas(pedidos)).toEqual(referenciaAnterior(pedidos))
  }, 20_000)

  it('bordes: medianoche de Bogotá, empates de hora, fiados a 7 días, fechas vacías o inválidas y venta anónima', () => {
    const t = (iso: string) => new Date(iso).toISOString()
    const pedidos = [
      pedido(1, 'cli-a', t('2026-12-22T05:00:00.000Z')), // 00:00 Bogotá: hoy
      pedido(2, 'cli-a', t('2026-12-22T04:59:59.999Z')), // 23:59 de ayer
      pedido(3, 'cli-a', t('2026-12-22T15:00:00.000Z')),
      pedido(4, 'cli-a', t('2026-12-22T15:00:00.000Z')), // empate exacto
      pedido(5, 'cli-a', t('2026-12-22T15:30:00.000Z'), { estadoEntrega: 'ANULADO' }),
      pedido(6, 'cli-b', t('2026-12-22T18:00:00.000Z'), { saldo: '3000' }),
      pedido(7, 'cli-b', new Date(AHORA.getTime() - 7 * DIA).toISOString(), { saldo: 2000 }), // justo 7 días
      pedido(8, 'cli-b', new Date(AHORA.getTime() - 7 * DIA - 1).toISOString(), { saldo: 2000 }),
      pedido(9, 'cli-c', ''),
      pedido(10, 'cli-c', 'no-es-fecha', { saldo: 1000 }),
      pedido(11, 'cli-c', t('2026-12-22T20:00:00.000Z'), { saldo: 1000 }),
      pedido(12, CANONICAL_CONSUMIDOR_FINAL_ID, t('2026-12-22T20:00:00.000Z'), { saldo: 1000 }),
      pedido(13, CANONICAL_CONSUMIDOR_FINAL_ID, t('2026-12-22T20:10:00.000Z'), { saldo: 1000 }),
      pedido(14, 'cli-d', t('2026-12-22T22:59:00.000Z')),
      pedido(15, 'cli-d', t('2026-12-22T21:00:00.000Z')),
      pedido(16, 'cli-d', t('2026-12-22T21:59:00.000Z')),
    ]
    const esperado = referenciaAnterior(pedidos)
    expect(esperado.size).toBeGreaterThan(0)
    expect(soloReescritas(pedidos)).toEqual(esperado)
  })
})
