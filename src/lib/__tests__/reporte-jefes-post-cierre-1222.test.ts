// @tests #1222 fase 2 — Reporte Jefes 04 «Después del cierre». Lectura en vivo que NO cambia las páginas 01–03.
import { describe, expect, it } from 'vitest'
import { construirReporteJefes, type CierreGuardadoParaReporte } from '@/lib/reporte-jefes'
import type { CobroPostCierre, CobrosPostCierre } from '@/lib/cobros-post-cierre'

const cierre: CierreGuardadoParaReporte = {
  fecha: '2026-03-24',
  horaCierre: new Date('2026-03-24T23:00:00Z'), // 6:00 p. m. Bogotá
  createdAt: new Date('2026-03-24T23:00:00Z'),
  baseDia: 50000, efectivo: 300000, gastos: 0, comisiones: 0, fiado: 0,
  stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0, stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
  stockIniBotellon: null, prodBotellon: null, stockFinBotellon: null,
  aguaVendida: 0, hieloVendido: 0, botellonVendido: 0,
  reporte: {},
}

function fila(extra: Partial<CobroPostCierre>): CobroPostCierre {
  return {
    pagoId: 'p1', abonoId: null, ingresoSaldoFavorId: null, pedidoNumero: 812, cliente: 'Tienda La 15',
    metodo: 'EFECTIVO', monto: 20000, corregido: 0, esEfectivo: true, tipo: 'COBRO_ANTERIOR',
    registradoAt: '2026-03-24T23:30:00Z', recibidoPor: null, registradoPor: 'Juan', responsable: 'Juan',
    responsableClave: 'U:juan', neto: 20000, entrega: null, entregable: true,
    ...extra,
  }
}

const cobros: CobrosPostCierre = {
  filas: [
    fila({}),
    fila({ pagoId: 'p2', pedidoNumero: 815, tipo: 'VENTA_NUEVA', monto: 12000, neto: 12000, entregable: false,
      entrega: { entregaId: 'e1', encargado: 'Marta', at: '2026-03-25T00:10:00Z' } }),
    fila({ pagoId: 'p3', pedidoNumero: 790, metodo: 'NEQUI', esEfectivo: false, monto: 15000, neto: 15000, entregable: false }),
  ],
  totales: {
    efectivo: 32000, digital: 15000, credito: 0, cantidad: 3, entregado: 12000, porEntregar: 20000,
    porEntregarPorResponsable: [{ responsableClave: 'U:juan', responsable: 'Juan', total: 20000, cantidad: 1 }],
  },
}

describe('#1222 fase 2 — Reporte Jefes 04', () => {
  it('sin lectura posterior el reporte sigue con sus tres páginas', () => {
    expect(construirReporteJefes(cierre).secciones.map(s => s.numero)).toEqual(['01', '02', '03'])
    expect(construirReporteJefes(cierre, null).secciones).toHaveLength(3)
  })

  it('sin cobros después del cierre la página 04 no aparece', () => {
    const vacio: CobrosPostCierre = { filas: [], totales: { ...cobros.totales, efectivo: 0, digital: 0, cantidad: 0, entregado: 0, porEntregar: 0, porEntregarPorResponsable: [] } }
    expect(construirReporteJefes(cierre, vacio).secciones).toHaveLength(3)
  })

  it('agrega la página 04 sin cambiar las páginas 01 a 03', () => {
    const sin = construirReporteJefes(cierre)
    const con = construirReporteJefes(cierre, cobros)
    expect(con.secciones.slice(0, 3)).toEqual(sin.secciones)
    const s04 = con.secciones[3]
    expect(s04.numero).toBe('04')
    expect(s04.subtitulo).toBe('04 · Lo que entró después de las 6:00 p. m. No cambia el cierre.')
    const tabla = s04.bloques.find(b => b.tipo === 'tabla')
    expect(tabla).toMatchObject({ columnas: ['Qué fue', 'Monto', 'Lo tiene', 'Entrega'] })
    if (tabla?.tipo !== 'tabla') throw new Error('sin tabla')
    expect(tabla.filas.map(f => f.celdas)).toEqual([
      ['Cobro #812 · Tienda La 15', '$20.000 efectivo', 'Juan · 6:30 p. m.', 'Por entregar'],
      ['Venta #815 · Tienda La 15', '$12.000 efectivo', 'Juan · 6:30 p. m.', 'Entregado a Marta 7:10 p. m.'],
      ['Cobro #790 · Tienda La 15', '$15.000 nequi', 'Juan · 6:30 p. m.', 'Digital'],
      ['Efectivo después del cierre', '$32.000', 'Entregado $12.000', 'Por entregar $20.000'],
    ])
    expect(s04.bloques).toContainEqual({ tipo: 'destacado', etiqueta: 'Por entregar · Juan', valor: '$20.000', detalle: '1 cobro' })
  })
})
