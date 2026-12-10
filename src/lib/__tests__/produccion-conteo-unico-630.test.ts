// @tests #630 F4A — un solo conteo de unidades buenas por producto; stock final físico opcional ("sin dato" ≠ 0).
import { describe, it, expect } from 'vitest'
import { ProduccionCreateSchema, ProduccionUpdateSchema } from '@/lib/validators'

const base = { turno: 'MANANA' as const, trabajadorId: 't1' }
const hielo = { producto: 'PACA_HIELO' as const }

describe('ProduccionCreateSchema · conteo único (#630 F4A)', () => {
  it('acepta `producido` y lo refleja en conteoA/conteoB sin promediar', () => {
    const r = ProduccionCreateSchema.parse({
      ...base,
      items: [{ producto: 'PACA_AGUA', producido: 25 }, { ...hielo, producido: 0 }],
    })
    const agua = r.items.find(i => i.producto === 'PACA_AGUA')!
    expect([agua.producido, agua.conteoA, agua.conteoB]).toEqual([25, 25, 25])
  })

  it('un cliente anterior con conteoA/conteoB iguales sigue funcionando', () => {
    const r = ProduccionCreateSchema.parse({
      ...base,
      items: [{ producto: 'PACA_AGUA', conteoA: 30, conteoB: 30 }, { ...hielo, conteoA: 0, conteoB: 0 }],
    })
    expect(r.items.find(i => i.producto === 'PACA_AGUA')!.producido).toBe(30)
  })

  it('un cliente anterior con A≠B conserva el promedio de hoy (contrato offline preservado)', () => {
    const r = ProduccionCreateSchema.parse({
      ...base,
      items: [{ producto: 'PACA_AGUA', conteoA: 30, conteoB: 31 }, { ...hielo, conteoA: 0, conteoB: 0 }],
    })
    const agua = r.items.find(i => i.producto === 'PACA_AGUA')!
    expect([agua.conteoA, agua.conteoB, agua.producido]).toEqual([30, 31, 31])
  })

  it('exige un conteo: sin producido ni A/B se rechaza', () => {
    expect(ProduccionCreateSchema.safeParse({
      ...base, items: [{ producto: 'PACA_AGUA' }, { ...hielo, producido: 0 }],
    }).success).toBe(false)
  })

  it('rechaza `producido` contradictorio con conteoA/conteoB', () => {
    expect(ProduccionCreateSchema.safeParse({
      ...base, items: [{ producto: 'PACA_AGUA', producido: 10, conteoA: 12, conteoB: 12 }, { ...hielo, producido: 0 }],
    }).success).toBe(false)
  })

  it('rechaza negativos y no enteros', () => {
    for (const producido of [-1, 1.5]) {
      expect(ProduccionCreateSchema.safeParse({
        ...base, items: [{ producto: 'PACA_AGUA', producido }, { ...hielo, producido: 0 }],
      }).success).toBe(false)
    }
  })

  it('stockFinFisico omitido queda sin dato (undefined), no 0; 0 explícito se conserva', () => {
    const sin = ProduccionCreateSchema.parse({ ...base, items: [{ producto: 'PACA_AGUA', producido: 5 }, { ...hielo, producido: 0 }] })
    expect(sin.items[0].stockFinFisico).toBeUndefined()
    const cero = ProduccionCreateSchema.parse({ ...base, items: [{ producto: 'PACA_AGUA', producido: 5, stockFinFisico: 0 }, { ...hielo, producido: 0 }] })
    expect(cero.items[0].stockFinFisico).toBe(0)
  })
})

describe('ProduccionUpdateSchema · conteo único (#630 F4A)', () => {
  it('acepta `producido` en un item', () => {
    const r = ProduccionUpdateSchema.safeParse({
      items: [{ producto: 'PACA_AGUA', producido: 40 }, { producto: 'PACA_HIELO' }],
    })
    expect(r.success).toBe(true)
  })

  it('rechaza `producido` contradictorio con conteoA/conteoB', () => {
    expect(ProduccionUpdateSchema.safeParse({
      items: [{ producto: 'PACA_AGUA', producido: 40, conteoA: 41 }, { producto: 'PACA_HIELO' }],
    }).success).toBe(false)
  })

  it('stockFinFisico null borra el conteo físico (vuelve a «sin dato»)', () => {
    const r = ProduccionUpdateSchema.parse({
      items: [{ producto: 'PACA_AGUA', stockFinFisico: null }, { producto: 'PACA_HIELO' }],
    })
    expect(r.items![0].stockFinFisico).toBeNull()
  })
})

describe('conteoFinalAlcance (#630 F4A)', () => {
  const items = [{ producto: 'PACA_AGUA' as const, producido: 5, stockFinFisico: 5 }, { producto: 'PACA_HIELO' as const, producido: 0 }]
  it('acepta TURNO y DIA en el alta y la corrección', () => {
    for (const a of ['TURNO', 'DIA'] as const) {
      expect(ProduccionCreateSchema.parse({ ...base, items, conteoFinalAlcance: a }).conteoFinalAlcance).toBe(a)
      expect(ProduccionUpdateSchema.parse({ conteoFinalAlcance: a }).conteoFinalAlcance).toBe(a)
    }
  })
  it('es opcional (cliente anterior) y rechaza otros valores', () => {
    expect(ProduccionCreateSchema.parse({ ...base, items }).conteoFinalAlcance).toBeUndefined()
    expect(ProduccionCreateSchema.safeParse({ ...base, items, conteoFinalAlcance: 'SEMANA' }).success).toBe(false)
  })
  it('en la corrección null lo borra y basta como único campo', () => {
    expect(ProduccionUpdateSchema.parse({ conteoFinalAlcance: null }).conteoFinalAlcance).toBeNull()
  })
})
