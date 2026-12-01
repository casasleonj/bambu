import { describe, it, expect } from 'vitest'
import { resolverCampoCobro } from '../cobro-campo'

describe('resolverCampoCobro (#1083)', () => {
  it('efectivo igual al total → pago completo sin excedente', () => {
    expect(resolverCampoCobro('EFECTIVO', 10000, '10000')).toEqual({ accion: 'COMPLETO', pagos: [], recibido: '', tope: false })
  })

  it('efectivo mayor al total → pago completo; el excedente queda como recibido (cambio), no como pago', () => {
    expect(resolverCampoCobro('EFECTIVO', 10000, '20000')).toEqual({ accion: 'COMPLETO', pagos: [], recibido: '20000', tope: false })
  })

  it('efectivo menor al total → pago parcial con lo recibido', () => {
    expect(resolverCampoCobro('EFECTIVO', 10000, '6000')).toEqual({
      accion: 'PARCIAL',
      pagos: [{ metodo: 'EFECTIVO', monto: 6000 }],
      recibido: '',
      tope: false,
    })
  })

  it.each(['TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'] as const)('%s mayor al total se limita al total (sin cambio)', (m) => {
    expect(resolverCampoCobro(m, 10000, '20000')).toEqual({ accion: 'COMPLETO', pagos: [], recibido: '', tope: true })
  })

  it('campo vacío o inválido cuenta como 0: parcial en cero (todo queda de saldo)', () => {
    expect(resolverCampoCobro('NEQUI', 10000, '').pagos).toEqual([{ metodo: 'NEQUI', monto: 0 }])
    expect(resolverCampoCobro('NEQUI', 10000, 'abc').pagos).toEqual([{ metodo: 'NEQUI', monto: 0 }])
    expect(resolverCampoCobro('EFECTIVO', 10000, '-5').pagos).toEqual([{ metodo: 'EFECTIVO', monto: 0 }])
  })

  it('totales con decimales se comparan en centavos', () => {
    expect(resolverCampoCobro('EFECTIVO', 0.1 + 0.2, '0.3').accion).toBe('COMPLETO')
    expect(resolverCampoCobro('EFECTIVO', 2500.5, '2500.49').accion).toBe('PARCIAL')
  })
})
