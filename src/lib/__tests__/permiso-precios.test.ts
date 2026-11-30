// @tests #1057 — reglas puras del permiso «puede modificar precios»
import { describe, it, expect } from 'vitest'
import { hayCambioDePrecioManual, hayPrecioManual, resolverCambioTitularPrecios } from '@/lib/permiso-precios'

describe('hayPrecioManual', () => {
  it('detecta un precio a mano en líneas o en la forma antigua por producto', () => {
    expect(hayPrecioManual([{ precioManual: 2000 }])).toBe(true)
    expect(hayPrecioManual([{ precioManual: undefined }, { precioManual: null }])).toBe(false)
    expect(hayPrecioManual(undefined, { PACA_AGUA: 1500 })).toBe(true)
    expect(hayPrecioManual([{ precioManual: 0 }], { PACA_AGUA: undefined })).toBe(false)
  })
})

describe('hayCambioDePrecioManual', () => {
  const actuales = [{ producto: 'PACA_AGUA', precio: 2000, precioOrigen: 'manual' }, { producto: 'PACA_HIELO', precio: 2500, precioOrigen: 'volumen' }]
  it('reenviar el mismo precio a mano que ya tiene el pedido no es un cambio', () => {
    expect(hayCambioDePrecioManual([{ producto: 'PACA_AGUA', precioManual: 2000 }], actuales)).toBe(false)
  })
  it('un precio distinto, o a mano sobre una línea que no lo era, sí es un cambio', () => {
    expect(hayCambioDePrecioManual([{ producto: 'PACA_AGUA', precioManual: 1900 }], actuales)).toBe(true)
    expect(hayCambioDePrecioManual([{ producto: 'PACA_HIELO', precioManual: 2500 }], actuales)).toBe(true)
    expect(hayCambioDePrecioManual([{ producto: 'BOTELLON', precioManual: 7000 }], actuales)).toBe(true)
  })
  it('sin precios a mano no hay cambio', () => {
    expect(hayCambioDePrecioManual([{ producto: 'PACA_AGUA' }], actuales)).toBe(false)
  })
})

describe('resolverCambioTitularPrecios', () => {
  const base = { actorId: 'A', actorEsTitular: true, destinoId: 'B', destinoActivo: true, destinoEraTitular: false, destinoSeraTitular: true, otrosTitularesActivos: 1 }
  it('un titular puede dar el permiso a otra persona activa', () => expect(resolverCambioTitularPrecios(base)).toEqual({}))
  it('quien no es titular no puede darlo ni quitarlo', () => {
    expect(resolverCambioTitularPrecios({ ...base, actorEsTitular: false }).error).toBe('ACTOR_NO_TITULAR')
    expect(resolverCambioTitularPrecios({ ...base, actorEsTitular: false, destinoEraTitular: true, destinoSeraTitular: false }).error).toBe('ACTOR_NO_TITULAR')
  })
  it('nadie se lo concede a sí mismo', () => expect(resolverCambioTitularPrecios({ ...base, destinoId: 'A' }).error).toBe('AUTOCONCESION'))
  it('no se da a una persona inactiva', () => expect(resolverCambioTitularPrecios({ ...base, destinoActivo: false }).error).toBe('DESTINO_INACTIVO'))
  it('no se puede quitar al último titular, pero sí a uno si hay otro', () => {
    const quitar = { ...base, destinoId: 'B', destinoEraTitular: true, destinoSeraTitular: false }
    expect(resolverCambioTitularPrecios({ ...quitar, otrosTitularesActivos: 0 }).error).toBe('ULTIMO_TITULAR')
    expect(resolverCambioTitularPrecios({ ...quitar, otrosTitularesActivos: 1 })).toEqual({})
  })
  it('sin cambio efectivo no hay nada que validar', () => {
    expect(resolverCambioTitularPrecios({ ...base, actorEsTitular: false, destinoEraTitular: true, destinoSeraTitular: true })).toEqual({})
  })
})
