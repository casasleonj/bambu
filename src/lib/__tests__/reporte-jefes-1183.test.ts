import { describe, expect, it } from 'vitest'
import {
  construirReporteJefes,
  cierreGuardadoDesdeFila,
  redondearCentena,
  validarConteosReporte,
  NO_INFORMADAS,
  SIN_REGISTRAR,
  type BloqueReporte,
  type CierreGuardadoParaReporte,
  type ReporteJefes,
} from '@/lib/reporte-jefes'

const conteosOk = { tubularesAgua: 4, tubularesHielo: 2, reempaquesAgua: 7 }

function cierre(extra: Partial<CierreGuardadoParaReporte> = {}, reporte: Record<string, unknown> = {}): CierreGuardadoParaReporte {
  return {
    fecha: '2026-12-11',
    horaCierre: new Date('2026-12-12T00:42:00Z'),
    createdAt: new Date('2026-12-12T00:42:00Z'),
    baseDia: 50000,
    efectivo: 300000,
    gastos: 20000,
    comisiones: 45000,
    fiado: 15000,
    stockIniAgua: 10, prodAgua: 100, stockFinAgua: 30,
    stockIniHielo: 5, prodHielo: 40, stockFinHielo: 5,
    stockIniBotellon: null, prodBotellon: null, stockFinBotellon: null,
    aguaVendida: 80, hieloVendido: 38, botellonVendido: 0,
    reporte,
    ...extra,
  }
}

const textos = (r: ReporteJefes): string => JSON.stringify(r.secciones)
const bloquesDe = (r: ReporteJefes, n: '01' | '02' | '03'): BloqueReporte[] => r.secciones.find((s) => s.numero === n)!.bloques
const tablaTras = (bloques: BloqueReporte[], subtitulo: string) => {
  const i = bloques.findIndex((b) => b.tipo === 'subtitulo' && b.texto === subtitulo)
  const t = bloques.slice(i + 1).find((b) => b.tipo === 'tabla')
  if (!t || t.tipo !== 'tabla') throw new Error(`sin tabla tras ${subtitulo}`)
  return t
}

describe('#1183 validarConteosReporte', () => {
  it.each(['tubularesAgua', 'tubularesHielo', 'reempaquesAgua'] as const)('rechaza %s vacío, uno a la vez', (campo) => {
    for (const vacio of [undefined, null, '']) {
      const r = validarConteosReporte({ ...conteosOk, [campo]: vacio })
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(Object.keys(r.campos)).toEqual([campo])
        expect(r.mensaje).toContain('Si no hay, escribe 0.')
      }
    }
  })

  it('acepta los tres en 0 explícito y sueltas vacías como no informadas', () => {
    const r = validarConteosReporte({ tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 })
    expect(r).toEqual({ ok: true, conteos: { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0, unidadesSueltas: null } })
  })

  it('rechaza decimales, negativos, textos y la falta del objeto', () => {
    for (const malo of [1.5, -1, '3', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validarConteosReporte({ ...conteosOk, tubularesAgua: malo }).ok).toBe(false)
    }
    const sinNada = validarConteosReporte(undefined)
    expect(sinNada.ok).toBe(false)
    if (!sinNada.ok) expect(Object.keys(sinNada.campos).sort()).toEqual(['reempaquesAgua', 'tubularesAgua', 'tubularesHielo'])
  })

  it('las unidades sueltas son opcionales pero, si llegan, enteras desde 0', () => {
    expect(validarConteosReporte({ ...conteosOk, unidadesSueltas: 3 })).toMatchObject({ ok: true, conteos: { unidadesSueltas: 3 } })
    expect(validarConteosReporte({ ...conteosOk, unidadesSueltas: 0 })).toMatchObject({ ok: true, conteos: { unidadesSueltas: 0 } })
    expect(validarConteosReporte({ ...conteosOk, unidadesSueltas: -2 }).ok).toBe(false)
  })
})

describe('#1183 redondearCentena', () => {
  it('aproxima a la centena más cercana', () => {
    expect(redondearCentena(45049)).toBe(45000)
    expect(redondearCentena(45050)).toBe(45100)
    expect(redondearCentena(0)).toBe(0)
  })
})

describe('#1183 construirReporteJefes', () => {
  it('cierre antiguo sin datos nuevos: Sin registrar, sin recalcular', () => {
    const r = construirReporteJefes(cierre())
    expect(r.conConteos).toBe(false)
    expect(r.archivo).toBe('Reporte-Jefes-2026-12-11.pdf')
    expect(r.horaCierre).toBe('7:42 p. m.')
    const tub = tablaTras(bloquesDe(r, '03'), 'Tubulares y reempaques')
    expect(tub.filas.map((f) => f.celdas[1])).toEqual([SIN_REGISTRAR, SIN_REGISTRAR, SIN_REGISTRAR, SIN_REGISTRAR])
    expect(textos(r)).toContain('DIFERENCIA: SIN REGISTRAR')
    expect(textos(r)).toContain(`${SIN_REGISTRAR}: este cierre no guardó las ventas por precio.`)
  })

  it('arqueo con base: muestra contado sin base y faltante por conciliar', () => {
    const r = construirReporteJefes(cierre({}, { totalContado: 280000, efectivoEsperado: 285000, diferenciaArqueo: -5000 }))
    const b = bloquesDe(r, '01')
    expect(b[0]).toMatchObject({ tipo: 'destacado', valor: '$230.000' })
    const filas = tablaTras(b, 'Así se concilió la caja').filas.map((f) => f.celdas)
    expect(filas).toContainEqual(['Efectivo esperado sin base', '$235.000'])
    expect(filas).toContainEqual(['Efectivo contado sin base', '$230.000'])
    expect(b).toContainEqual(expect.objectContaining({ tipo: 'aviso', tono: 'mal', texto: 'FALTANTE POR CONCILIAR $5.000' }))
  })

  it('arqueo sin base: los dos lados iguales y caja que cuadra', () => {
    const r = construirReporteJefes(cierre({ baseDia: 0 }, { totalContado: 235000, efectivoEsperado: 235000, diferenciaArqueo: 0 }))
    const filas = tablaTras(bloquesDe(r, '01'), 'Así se concilió la caja').filas.map((f) => f.celdas)
    expect(filas).toContainEqual(['Efectivo esperado con base', '$235.000'])
    expect(filas).toContainEqual(['Efectivo esperado sin base', '$235.000'])
    expect(textos(r)).toContain('LA CAJA CUADRA $0')
  })

  it('sobrante por conciliar', () => {
    const r = construirReporteJefes(cierre({}, { totalContado: 290000, efectivoEsperado: 285000, diferenciaArqueo: 5000 }))
    expect(textos(r)).toContain('SOBRANTE POR CONCILIAR $5.000')
  })

  it('inventario: Cuadra y No cuadra por producto', () => {
    // agua 10+100-80 = 30 (cuadra); hielo 5+40-38 = 7 esperado vs 5 físico (no cuadra)
    const r = construirReporteJefes(cierre())
    const inv = tablaTras(bloquesDe(r, '03'), 'Inventario al cierre')
    expect(inv.filas.map((f) => f.celdas.at(-1))).toEqual(['Cuadra', 'No cuadra'])
    expect(textos(r)).toContain('NO CUADRA: faltan 2 pacas de hielo')
  })

  it('conteos guardados, sueltas no informadas, ventas por precio y canal, fiados y abonos separados', () => {
    const reporte = {
      datosReporteJefes: {
        version: 1,
        conteos: { tubularesAgua: 0, tubularesHielo: 3, reempaquesAgua: 12, unidadesSueltas: null },
        ventasPorPrecio: [
          { producto: 'PACA_AGUA', canal: 'PUNTO', precio: 3000, cantidad: 10, subtotal: 30000 },
          { producto: 'PACA_AGUA', canal: 'DOMICILIO', precio: 3000, cantidad: 5, cantidadRegalo: 1, subtotal: 15000 },
          { producto: 'PACA_HIELO', canal: 'DOMICILIO', precio: 4000, cantidad: 2, subtotal: 8000 },
        ],
        ventasSinPrecio: 0,
      },
      fiadosDelDia: [{ numero: 41, cliente: 'Cliente A', saldo: 15000 }],
      abonosDelDia: { abonos: [{ numero: 'AB-1', cliente: 'Cliente B', pedidoNumero: 12, metodo: 'NEQUI', monto: 20000, corregido: 0 }] },
      comisionesAuto: {
        selladores: [{ nombre: 'Sellador 1', total: 20040, pagado: 20040 }],
        repartidores: [{ nombre: 'Repartidor 1', total: 25000, pagado: 24960, entregasAgua: 15, entregasHielo: 2 }],
      },
    }
    const r = construirReporteJefes(cierre({}, reporte))
    expect(r.conConteos).toBe(true)
    const tub = tablaTras(bloquesDe(r, '03'), 'Tubulares y reempaques').filas.map((f) => f.celdas[1])
    expect(tub).toEqual(['0', '3', '12', NO_INFORMADAS])

    const ventas = tablaTras(bloquesDe(r, '02'), 'Ventas por precio y producto').filas.map((f) => f.celdas)
    expect(ventas[0]).toEqual(['Pacas de agua', '$3.000', '15', '$45.000'])
    expect(ventas.at(-1)).toEqual(['Valor de lo vendido', '', '', '$53.000'])
    const canal = tablaTras(bloquesDe(r, '02'), 'Punto y domicilio').filas.map((f) => f.celdas)
    expect(canal[1]).toEqual(['Domicilio', '6', '2', '0', '$23.000'])

    const fiados = tablaTras(bloquesDe(r, '02'), 'Fiados de entregas del día').filas
    expect(fiados.at(-1)?.celdas).toEqual(['', 'Total de fiados', '$15.000'])
    const abonos = tablaTras(bloquesDe(r, '02'), 'Abonos de pedidos anteriores').filas
    expect(abonos[0].celdas).toEqual(['#12', 'Cliente B', 'Nequi', '$20.000'])
    expect(textos(r)).toContain('no suman a las ventas del día')

    const com = tablaTras(bloquesDe(r, '03'), 'Pago de comisión').filas.map((f) => f.celdas)
    expect(com[0]).toEqual(['Sellador 1 · sellador', '$20.000', '$20.040', '$20.040'])
    expect(com[1]).toEqual(['Repartidor 1 · repartidor', '$25.000', '$24.960', '$25.000'])
    expect(bloquesDe(r, '03')).toContainEqual({ tipo: 'subtitulo', texto: 'Pago de comisión', nota: '(aproximado a la centena más cercana)' })
  })

  it('datos guardados con conteos inválidos se tratan como no registrados (no se inventa un 0)', () => {
    const r = construirReporteJefes(cierre({}, { datosReporteJefes: { version: 1, conteos: { tubularesAgua: 1 }, ventasPorPrecio: [], ventasSinPrecio: 0 } }))
    expect(r.conConteos).toBe(false)
  })

  it('cierreGuardadoDesdeFila convierte Decimal y reporte en texto', () => {
    const decimal = (v: number) => ({ toNumber: () => v, toString: () => String(v) })
    const c = cierreGuardadoDesdeFila({
      fecha: new Date('2026-12-11T05:00:00Z'), horaCierre: null, createdAt: new Date('2026-12-12T00:42:00Z'),
      baseDia: decimal(50000), efectivo: decimal(1), gastos: decimal(0), comisiones: decimal(0), fiado: decimal(0),
      stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0, stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
      stockIniBotellon: null, prodBotellon: null, stockFinBotellon: null, aguaVendida: 0, hieloVendido: 0, botellonVendido: 0,
      reporte: JSON.stringify({ datosReporteJefes: { version: 1, conteos: { ...conteosOk }, ventasPorPrecio: null, ventasSinPrecio: 0 } }),
    } as Parameters<typeof cierreGuardadoDesdeFila>[0], '2026-12-11')
    expect(c.baseDia).toBe(50000)
    expect(construirReporteJefes(c).conConteos).toBe(true)
  })
})
