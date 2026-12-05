// @tests #865 / #1060 D10 M3 — motivo categorizado y segunda aprobación
import { describe, it, expect } from 'vitest'
import { componerMotivo, requiereSegundaAprobacion } from '../fiado-traslado-motivo'

describe('componerMotivo', () => {
  it('usa la etiqueta de la categoría y añade el detalle si hay', () => {
    expect(componerMotivo('NO_COBRO_REPARTIDOR')).toBe('No cobró el repartidor')
    expect(componerMotivo('NO_AVISO_ADMINISTRACION', '  se olvidó  ')).toBe('No se avisó desde administración: se olvidó')
  })
  it('«Otro» exige detalle', () => {
    expect(componerMotivo('OTRO')).toBeNull()
    expect(componerMotivo('OTRO', '   ')).toBeNull()
    expect(componerMotivo('OTRO', 'cliente cerró')).toBe('Otro: cliente cerró')
  })
})

describe('requiereSegundaAprobacion', () => {
  it('sí si el responsable tiene rol administrativo o es quien autoriza', () => {
    expect(requiereSegundaAprobacion({ rol: 'ADMIN', userId: null }, 'u1')).toBe(true)
    expect(requiereSegundaAprobacion({ rol: 'REPARTIDOR', userId: 'u1' }, 'u1')).toBe(true)
  })
  it('no para un repartidor distinto de quien autoriza', () => {
    expect(requiereSegundaAprobacion({ rol: 'REPARTIDOR', userId: 'u2' }, 'u1')).toBe(false)
    expect(requiereSegundaAprobacion({ rol: 'REPARTIDOR', userId: null }, 'u1')).toBe(false)
  })
})
