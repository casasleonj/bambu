// @tests ADR-CIERRE-002 §5 — señales del cierre (avisos, nunca bloqueos)
import { describe, it, expect } from 'vitest'
import { calcularSenales } from '../senales-cierre.service'

const base = { discrepanciasPorProducto: [], ventasLibres: [], sobranteFaltanteCaja: 0, umbralCaja: 5000 }

describe('calcularSenales', () => {
  it('sin nada raro: sin señales', () => {
    expect(calcularSenales(base)).toEqual([])
  })

  it('venta libre fiada que tapa un faltante → señal con las unidades', () => {
    // Faltaban 5, el repartidor registró 5 pacas fiadas → discrepancia final 0.
    const s = calcularSenales({
      ...base,
      discrepanciasPorProducto: [{ producto: 'PACA_AGUA', discrepancia: 0 }],
      ventasLibres: [{ clienteId: 'c1', saldo: 11500, unidades: { PACA_AGUA: 5 } }],
    })
    expect(s).toHaveLength(1)
    expect(s[0].codigo).toBe('VENTA_LIBRE_FIADA_COMPENSA_FALTANTE')
    expect(s[0].mensaje).toContain('5 unidad')
  })

  it('venta fiada pero la mercancía cuadraba sin ella (sobrante): sin señal', () => {
    const s = calcularSenales({
      ...base,
      discrepanciasPorProducto: [{ producto: 'PACA_AGUA', discrepancia: -5 }],
      ventasLibres: [{ clienteId: 'c1', saldo: 11500, unidades: { PACA_AGUA: 5 } }],
    })
    expect(s).toEqual([])
  })

  it('venta pagada completo que tapa faltante: sin señal (no hay deuda que esconder)', () => {
    const s = calcularSenales({
      ...base,
      discrepanciasPorProducto: [{ producto: 'PACA_AGUA', discrepancia: 0 }],
      ventasLibres: [{ clienteId: 'c1', saldo: 0, unidades: { PACA_AGUA: 5 } }],
    })
    expect(s).toEqual([])
  })

  it('compensa solo una parte del faltante', () => {
    const s = calcularSenales({
      ...base,
      discrepanciasPorProducto: [{ producto: 'PACA_AGUA', discrepancia: 3 }], // aún faltan 3
      ventasLibres: [{ clienteId: 'c1', saldo: 4600, unidades: { PACA_AGUA: 2 } }],
    })
    expect(s[0].mensaje).toContain('2 unidad')
  })

  it('sobrante de caja en el umbral y sin nota → señal; con nota o por debajo → sin señal', () => {
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: 5000 })[0].codigo).toBe('SOBRANTE_CAJA_SIN_NOTA')
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: 9000 })[0].mensaje).toContain('9000')
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: 4999 })).toEqual([])
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: 9000, notaCaja: 'cobro de ayer' })).toEqual([])
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: 9000, notaCaja: '   ' })).toHaveLength(1)
  })

  it('un faltante de caja NO es sobrante (eso ya lo maneja la deuda con justificación)', () => {
    expect(calcularSenales({ ...base, sobranteFaltanteCaja: -9000 })).toEqual([])
  })
})

describe('señales de cambios (#446)', () => {
  const base = { discrepanciasPorProducto: [], ventasLibres: [], sobranteFaltanteCaja: 0, umbralCaja: 1000 }

  it('cambio a cliente sin pedido y cambio sin destino generan su señal', () => {
    const r = calcularSenales({ ...base, cambios: { aClienteSinPedido: 2, sinDestino: 1 } })
    expect(r.map((s) => s.codigo)).toEqual(['CAMBIO_A_CLIENTE_SIN_PEDIDO', 'CAMBIO_SIN_DESTINO'])
  })

  it('sin cambios atípicos (o sin el dato) no hay señal', () => {
    expect(calcularSenales({ ...base, cambios: { aClienteSinPedido: 0, sinDestino: 0 } })).toEqual([])
    expect(calcularSenales(base)).toEqual([])
  })
})

describe('PEDIDO_CORREGIDO_A_LA_BAJA (#712)', () => {
  it('sin correcciones: sin señal', () => {
    expect(calcularSenales({ ...base, correccionesALaBaja: { pedidos: 0, monto: 0 } })).toEqual([])
  })

  it('con pedidos bajados: una señal con la cantidad y el monto', () => {
    const s = calcularSenales({ ...base, correccionesALaBaja: { pedidos: 2, monto: 11500 } })
    expect(s).toHaveLength(1)
    expect(s[0].codigo).toBe('PEDIDO_CORREGIDO_A_LA_BAJA')
    expect(s[0].mensaje).toContain('2 pedido')
    expect(s[0].mensaje).toContain('11')
  })
})

// #1057 (F3 de #1060): el precio escrito en el cierre no se aplica y se avisa
import { preciosIgnoradosDelCierre } from '../senales-cierre.service'
describe('preciosIgnoradosDelCierre', () => {
  const pedido = { id: 'p1', numero: 1601, precioPacaAgua: 2500, precioPacaHielo: 2000, precioBotellonFab: 7000, precioBotellonDom: 7500, precioBolsaAgua: 300, precioBolsaHielo: 500 }
  it('avisa los pedidos cuyo precio escrito difiere del del pedido', () => {
    expect(preciosIgnoradosDelCierre([{ pedidoId: 'p1', preciosReales: { pacaAgua: 2000 } }], [pedido])).toEqual([1601])
  })
  it('el mismo precio, vacío (0) o sin precios no es un aviso', () => {
    expect(preciosIgnoradosDelCierre([{ pedidoId: 'p1', preciosReales: { pacaAgua: 2500, pacaHielo: 0 } }], [pedido])).toEqual([])
    expect(preciosIgnoradosDelCierre([{ pedidoId: 'p1' }], [pedido])).toEqual([])
    expect(preciosIgnoradosDelCierre([{ pedidoId: 'no-existe', preciosReales: { pacaAgua: 1 } }], [pedido])).toEqual([])
  })
  it('calcularSenales lo convierte en la señal PRECIO_CIERRE_IGNORADO con los números de pedido', () => {
    const senales = calcularSenales({ discrepanciasPorProducto: [], ventasLibres: [], sobranteFaltanteCaja: 0, umbralCaja: 1000, preciosIgnorados: [1601, 1602] })
    expect(senales).toHaveLength(1)
    expect(senales[0].codigo).toBe('PRECIO_CIERRE_IGNORADO')
    expect(senales[0].mensaje).toContain('#1601, #1602')
  })
})
