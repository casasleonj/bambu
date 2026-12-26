// @tests #353 / QA de #1313 — el botellón es del cliente: crear un embarque no revisa su stock en planta.
import { describe, it, expect } from 'vitest'
import { EmbarqueValidationService } from '../embarque-validation.service'
import { Carga } from '../../value-objects/Carga'

const service = new EmbarqueValidationService()
const carga = (c: Partial<Record<'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO', number>>) =>
  new Carga({ PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0, ...c })

describe('validarStock y el botellón del cliente (#353)', () => {
  it('stock de botellón negativo no bloquea cargar botellones', () => {
    const r = service.validarStock(carga({ PACA_AGUA: 10, BOTELLON: 2 }), { PACA_AGUA: 50, PACA_HIELO: 0, BOTELLON: -2, BOLSA_AGUA: 0, BOLSA_HIELO: 0 })
    expect(r).toEqual({ valid: true, errors: [] })
  })

  it('el stock del botellón no cuenta para decidir si hay stock estimado', () => {
    // El botellón está exento de revisión de stock; no altera la disponibilidad de las pacas.
    const r = service.validarStock(carga({ BOTELLON: 3 }), { PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: -2, BOLSA_AGUA: 0, BOLSA_HIELO: 0 })
    expect(r.valid).toBe(true)
  })

  it('las pacas se siguen revisando', () => {
    const r = service.validarStock(carga({ PACA_AGUA: 100, BOTELLON: 2 }), { PACA_AGUA: 50, PACA_HIELO: 0, BOTELLON: -2, BOLSA_AGUA: 0, BOLSA_HIELO: 0 })
    expect(r.valid).toBe(false)
    expect(r.errors.join(' ')).toContain('PACA_AGUA')
    expect(r.errors.join(' ')).not.toContain('BOTELLON')
  })
})

describe('estimado presente vs ausente (#452)', () => {
  const cero = { PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 }
  it('null conserva tope histórico; estimación cierta cero no autoriza carga de agua', () => {
    expect(service.validarStock(carga({ PACA_AGUA:30 }),null).valid).toBe(true)
    expect(service.validarStock(carga({ PACA_AGUA:31 }),null).valid).toBe(false)
    expect(service.validarStock(carga({ PACA_AGUA:1 }),cero).valid).toBe(false)
    expect(service.validarStock(carga({ PACA_AGUA:1 }),{...cero,PACA_HIELO:5}).valid).toBe(false)
    expect(service.validarStock(carga({ PACA_AGUA:6 }),{...cero,PACA_AGUA:4}).valid).toBe(true)
    expect(service.validarStock(carga({ PACA_AGUA:7 }),{...cero,PACA_AGUA:4}).valid).toBe(false)
  })
})
