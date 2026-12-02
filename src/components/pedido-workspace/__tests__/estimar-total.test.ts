import { describe, it, expect } from 'vitest'
import { estimarTotalOffline, precioUnitarioReferencia } from '../estimar-total'

const tabla = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 9, precio: 2500 },
    { cantMin: 10, cantMax: null, precio: 2300 },
  ],
}
const configs = [{ codigo: 'PACA_AGUA', aplicaDomicilio: true, sobreCostoDomicilio: 200 }]

describe('estimarTotalOffline (B-20)', () => {
  it('usa el tramo por cantidad', () => {
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 3 }], 'PUNTO', tabla, configs)).toBe(7500)
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 10 }], 'PUNTO', tabla, configs)).toBe(23000)
  })
  it('el precio por volumen ya incluye el domicilio: no suma recargo (#493)', () => {
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 3 }], 'DOMICILIO', tabla, configs)).toBe(7500)
  })
  it('el precio manual manda y no lleva recargo', () => {
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 2000 }], 'DOMICILIO', tabla, configs)).toBe(4000)
  })
  it('sin tabla cargada no inventa precios: null', () => {
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 3 }], 'PUNTO', {}, [])).toBeNull()
  })
  it('sin productos: null', () => {
    expect(estimarTotalOffline([], 'PUNTO', tabla, configs)).toBeNull()
  })

  it('#795 estima el importe con precio preciso también sin tabla de precios', () => {
    expect(estimarTotalOffline([{producto:'PACA_AGUA',cantidad:63,precioManual:2190.47619}],'PUNTO',{},[])).toBe(138000)
  })

  it('#795 no inventa un total con precisión que el servidor no puede conservar', () => {
    expect(estimarTotalOffline([{producto:'PACA_AGUA',cantidad:63,precioManual:2190.4761904}],'PUNTO',{},[])).toBeNull()
  })
})

// #1104: tabla como la de producción (rangos por canal; Domicilio primero, como la devuelve la API).
const tablaPorCanal = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' as const },
    { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO' as const },
    { cantMin: 4, cantMax: 9, precio: 2500, canal: 'AMBOS' as const },
    { cantMin: 10, cantMax: null, precio: 2300, canal: 'AMBOS' as const },
  ],
}

describe('#1104 · el estimador respeta el canal', () => {
  it('1–3 pacas: $3.000 en Domicilio y $2.800 en Punto, no el primer tramo que coincida', () => {
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 2 }], 'DOMICILIO', tablaPorCanal, [])).toBe(6000)
    expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 2 }], 'PUNTO', tablaPorCanal, [])).toBe(5600)
  })
  it('4–9 y 10+ valen igual en ambos canales', () => {
    for (const canal of ['PUNTO', 'DOMICILIO'] as const) {
      expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 4 }], canal, tablaPorCanal, [])).toBe(10000)
      expect(estimarTotalOffline([{ producto: 'PACA_AGUA', cantidad: 10 }], canal, tablaPorCanal, [])).toBe(23000)
    }
  })
})

describe('precioUnitarioReferencia (#1104)', () => {
  it('precio unitario del canal; el manual manda; sin tabla, null', () => {
    expect(precioUnitarioReferencia({ producto: 'PACA_AGUA', cantidad: 2 }, 'DOMICILIO', tablaPorCanal)).toBe(3000)
    expect(precioUnitarioReferencia({ producto: 'PACA_AGUA', cantidad: 2 }, 'PUNTO', tablaPorCanal)).toBe(2800)
    expect(precioUnitarioReferencia({ producto: 'PACA_AGUA', cantidad: 2, precioManual: 2000 }, 'PUNTO', tablaPorCanal)).toBe(2000)
    expect(precioUnitarioReferencia({ producto: 'PACA_AGUA', cantidad: 2 }, 'PUNTO', {})).toBeNull()
  })
})

