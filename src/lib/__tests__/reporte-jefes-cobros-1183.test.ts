import { describe, expect, it } from 'vitest'
import { desglosarCobros } from '@/lib/cierre-desglose-cobros'
import { leerCobrosReporte } from '@/lib/reporte-jefes-cobros'
import { construirReporteJefes, type CierreGuardadoParaReporte } from '@/lib/reporte-jefes'

const fecha = new Date('2026-12-24T12:00:00Z')
const desde = new Date('2026-12-24T05:00:00Z')
const hasta = new Date('2026-12-25T05:00:00Z')
const pago = (id: string, monto: number, metodo: string, confirmacion: string, entrega: number, cartera: number) => ({
  metodo, monto, pedidoFecha: fecha, pedidoId: 'p1', pedidoNumero: 11,
  evidenciaReporte: { id, cliente: 'Negocio sintético', fecha: fecha.toISOString(), confirmacion },
  clasificacion: { ventaDiaCentavos: entrega * 100, carteraCentavos: cartera * 100, aproximado: false },
})
const partes = () => desglosarCobros([
  pago('e', 10000, 'EFECTIVO', 'CONFIRMADO', 5000, 5000),
  pago('d', 7500, 'NEQUI', 'REPORTADO', 7500, 0),
  pago('x', 3000, 'TRANSFERENCIA', 'DISCREPANTE', 0, 3000),
  pago('b', 1000, 'BONO', 'CONFIRMADO', 1000, 0),
], desde, hasta, { total: 1500, totalEfectivo: 1000, abonosIndependientes: 2000, ajustesDeCobros: 500 }, 22000, {
  entregadoHoyPorPedidoCentavos: new Map([['p1', 1000000]]), pedidosSinPrecio: new Set(), detalleReporte: true,
})
const cierre = (reporte: unknown): CierreGuardadoParaReporte => ({
  fecha: '2026-12-24', horaCierre: fecha, createdAt: fecha, baseDia: 50000, efectivo: 10000, gastos: 2000,
  comisiones: 0, fiado: 5000, stockIniAgua: 10, prodAgua: 10, stockFinAgua: 7, stockIniHielo: 0,
  prodHielo: 0, stockFinHielo: 0, stockIniBotellon: null, prodBotellon: null, stockFinBotellon: null,
  aguaVendida: 15, hieloVendido: 0, botellonVendido: 0, reporte,
})

describe('#1183: datos reales y separados, no reconstrucciones de caja', () => {
  it('mantiene FIFO/anticipo e importe bruto, separa confirmados, no incluye Bono', () => {
    const d = partes()
    expect(d.total).toBe(22000)
    expect(d.ventasHoy.total).toBe(10000)
    expect(d.anticipos?.total).toBe(2500)
    expect(d.fiadosAnteriores.total).toBe(8000)
    expect(leerCobrosReporte(d)).toMatchObject({ confirmado: 1000000, pendienteDigital: 1050000, cartera: 800000, bruto: 2050000, entregaConfirmada: 500000, entregaPendiente: 500000 })
    expect(d.detallePagosReporte?.some(f => f.metodo === 'BONO')).toBe(false)
  })
  it('rechaza evidencia incompleta, duplicada o contradictoria', () => {
    const d = partes(), filas = d.detallePagosReporte!
    expect(leerCobrosReporte({ ...d, detallePagosReporte: filas.slice(1) })).toBeNull()
    expect(leerCobrosReporte({ ...d, detallePagosReporte: [...filas, filas[0]] })).toBeNull()
    expect(leerCobrosReporte({ ...d, detallePagosReporte: filas.map((f, i) => i === 1 ? { ...f, confirmacion: 'REPORTADO' } : f) })).toBeNull()
  })
  it('mismo modelo para cifras y detalle: caja real, pagos reportados y ajustes sin falsas sumas', () => {
    const r = construirReporteJefes(cierre({
      desgloseCobros: partes(), reglaVentas: 'ENTREGA', totalVentas: 15000,
      totalContado: 60000, efectivoEsperado: 60000, gastosCajaCalculados: 1000,
      ajustesInventario: { agua: 2 }, bono: 1000,
      abonosDelDia: { abonos: [{ cliente: 'Cartera', metodo: 'BONO', monto: 1000, corregido: 0 }], correcciones: [] },
      datosReporteJefes: { version: 1, conteos: { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 }, ventasPorPrecio: [], ventasSinPrecio: 0 },
    }))
    expect(r.resumen?.tarjetas).toHaveLength(6)
    expect(r.resumen?.tarjetas).toContainEqual(expect.objectContaining({ etiqueta: 'Pagos confirmados hoy', valor: '$10.000' }))
    expect(r.resumen?.tarjetas).toContainEqual(expect.objectContaining({ etiqueta: 'Digital sin verificar', valor: '$10.500' }))
    expect(r.resumen?.graficos).toHaveLength(1) // hubo crédito aplicado: no se fuerza la composición de ventas
    const texto = JSON.stringify(r.secciones)
    expect(texto).toContain('Discrepante')
    expect(texto).toContain('Bono (crédito, no dinero)')
    expect(texto).toContain('["Gastos de caja","− $1.000"]')
    expect(texto).toContain('CUADRA: todos los productos')
    expect(texto).toContain('Abonos y ajustes netos: $1.500')
  })
  it('solo grafica la composición completa cuando no hay crédito ni otra magnitud sin probar', () => {
    const r = construirReporteJefes(cierre({
      desgloseCobros: partes(), reglaVentas: 'ENTREGA', totalVentas: 15000, bono: 0,
      datosReporteJefes: { version: 1, conteos: { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 }, ventasPorPrecio: [], ventasSinPrecio: 0 },
    }))
    expect(r.resumen?.graficos).toHaveLength(2)
    expect(r.resumen?.graficos?.every(g => g.partes.reduce((s, p) => s + p.centavos, 0) === g.total)).toBe(true)
    const bloques = r.secciones[1].bloques
    const indice = bloques.findIndex(b => b.tipo === 'subtitulo' && b.texto === 'Cómo quedó lo entregado')
    expect(indice).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(bloques[indice + 1])).toContain('Total entregado')
  })
  it('conserva la metodología de gastos del cierre histórico y distingue los bonos corregidos', () => {
    const r = construirReporteJefes(cierre({
      totalContado: 60000, efectivoEsperado: 60000, desgloseCobros: partes(),
      abonosDelDia: { abonos: [], correcciones: [
        { abonoNumero: 'A1', metodo: 'BONO', monto: 1000 },
        { abonoNumero: 'A2', monto: 1500 },
      ] },
    }))
    const texto = JSON.stringify(r.secciones)
    expect(texto).toContain('["Gastos de caja","− $2.000"]')
    expect(texto).toContain('Regla anterior')
    expect(texto).toContain('["A1","Sin registrar","Bono (crédito, no dinero)"')
    expect(texto).toContain('["A2","Sin registrar","Sin registrar"')
    expect(texto.match(/Discrepante/g)?.length).toBeGreaterThanOrEqual(2)
  })
  it('cierre anterior sin prueba no presenta confirmación ni gráficos ficticios', () => {
    const r = construirReporteJefes(cierre({ desgloseCobros: { total: 10000 } }))
    expect(r.resumen?.tarjetas).toContainEqual(expect.objectContaining({ etiqueta: 'Pagos confirmados hoy', valor: 'Sin registrar' }))
    expect(r.resumen?.graficos).toEqual([])
  })
})
