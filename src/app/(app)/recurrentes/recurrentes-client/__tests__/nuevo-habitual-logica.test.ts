// @tests recurrentes/nuevo-habitual — #1236 (lógica pura del formulario)
import { describe, it, expect } from 'vitest'
import {
  opcionesDestino,
  habitualExistente,
  totalUnidades,
  ajustarPrimeraEntrega,
  primeraEntregaMinima,
  primeraEntregaPermitida,
  destinoSinDireccion,
  payloadHabitual,
} from '../nuevo-habitual-logica'
import type { Recurrente } from '../types'
import type { Cliente } from '@/components/pedido-form-unified/types'

const pedro: Cliente = {
  id: 'c1', nombre: 'Pedro Ruiz', telefono: '3110000000', direccion: 'Cra 1', barrio: 'Kennedy',
  negocios: [{ id: 'n1', nombre: 'Panadería Pedro Pan', direccion: null, barrio: 'Kennedy', linkUbicacion: null }],
}
const sinDireccion: Cliente = { id: 'c2', nombre: 'Tienda Don Pedro', telefono: '3100000000', barrio: 'Centro' }

const habitual = (over: Partial<Recurrente>): Recurrente => ({
  id: 'r1', activo: true, clienteId: null, negocioId: null, cliente: null, negocio: null,
  cadaNDias: 7, tipo: 'ENVIO', canal: 'DOMICILIO', horaPreferida: null, productos: {},
  ultimaGeneracion: null, proxGeneracion: null, saltos: [], pausaHasta: null, notas: null, ...over,
})

describe('opcionesDestino', () => {
  it('cada cliente da una opción de persona y una por cada negocio suyo', () => {
    expect(opcionesDestino([pedro]).map((o) => [o.tipo, o.id, o.nombre, o.detalle])).toEqual([
      ['cliente', 'c1', 'Pedro Ruiz', '3110000000 · Barrio Kennedy'],
      ['negocio', 'n1', 'Panadería Pedro Pan', 'Negocio de Pedro Ruiz · Barrio Kennedy'],
    ])
  })
})

describe('habitualExistente', () => {
  it('encuentra el habitual del cliente o del negocio, activo o no', () => {
    const [persona, negocio] = opcionesDestino([pedro])
    const lista = [habitual({ id: 'rc', clienteId: 'c1' }), habitual({ id: 'rn', negocioId: 'n1', activo: false })]
    expect(habitualExistente(lista, persona)?.id).toBe('rc')
    expect(habitualExistente(lista, negocio)?.id).toBe('rn')
    expect(habitualExistente([], persona)).toBeNull()
  })

  it('el habitual del cliente no bloquea crear uno para su negocio', () => {
    const [, negocio] = opcionesDestino([pedro])
    expect(habitualExistente([habitual({ clienteId: 'c1' })], negocio)).toBeNull()
  })
})

describe('totalUnidades', () => {
  it('suma los cinco productos', () => {
    expect(totalUnidades({ pacaAgua: 4, pacaHielo: 2, botellon: 0, bolsaAgua: 1, bolsaHielo: 0 })).toBe(7)
  })
})

describe('primera entrega', () => {
  it('la mínima es mañana en Bogotá, y si mañana es domingo pasa al lunes', () => {
    // Lunes 14-dic 23:30 Bogotá = martes 15 04:30 UTC.
    expect(primeraEntregaMinima(new Date('2026-12-15T04:30:00Z'))).toBe('2026-12-15')
    // Sábado 19-dic 10:00 Bogotá → mañana es domingo 20 → lunes 21.
    expect(primeraEntregaMinima(new Date('2026-12-19T15:00:00Z'))).toBe('2026-12-21')
  })

  it('un domingo se corre al lunes y lo avisa', () => {
    expect(ajustarPrimeraEntrega('2026-12-20')).toEqual({ fecha: '2026-12-21', eraDomingo: true })
    expect(ajustarPrimeraEntrega('2026-12-22')).toEqual({ fecha: '2026-12-22', eraDomingo: false })
  })
})

describe('destinoSinDireccion', () => {
  it('solo avisa a domicilio cuando no hay dirección escrita ni link de ubicación', () => {
    const [persona] = opcionesDestino([sinDireccion])
    expect(destinoSinDireccion(persona, 'DOMICILIO')).toBe(true)
    expect(destinoSinDireccion(persona, 'PUNTO')).toBe(false)
    expect(destinoSinDireccion({ ...persona, cliente: { ...sinDireccion, linkUbicacion: 'https://maps.app/x' } }, 'DOMICILIO')).toBe(false)
  })

  it('el negocio sin dirección usa la del cliente, como la generación', () => {
    const [, negocio] = opcionesDestino([pedro])
    expect(destinoSinDireccion(negocio, 'DOMICILIO')).toBe(false)
  })
})

describe('payloadHabitual', () => {
  it('manda exactamente cliente o negocio, la fecha a medianoche de Bogotá y omite lo vacío', () => {
    const [persona, negocio] = opcionesDestino([pedro])
    const base = {
      productos: { pacaAgua: 4, pacaHielo: 2, botellon: 0, bolsaAgua: 0, bolsaHielo: 0 },
      cadaNDias: 2, primeraEntrega: '2026-12-16', canal: 'DOMICILIO' as const, horaPreferida: '', notas: '  ',
    }
    expect(payloadHabitual({ ...base, destino: persona })).toEqual({
      clienteId: 'c1', canal: 'DOMICILIO', cadaNDias: 2,
      proxGeneracion: '2026-12-16T05:00:00.000Z',
      productos: { pacaAgua: 4, pacaHielo: 2, botellon: 0, bolsaAgua: 0, bolsaHielo: 0 },
    })
    const conNegocio = payloadHabitual({ ...base, destino: negocio, horaPreferida: '08:30', notas: 'Puerta de atrás' })
    expect(conNegocio).toMatchObject({ negocioId: 'n1', horaPreferida: '08:30', notas: 'Puerta de atrás' })
    expect(conNegocio).not.toHaveProperty('clienteId')
  })
})

// QA en navegador de Ernei (14-dic-2026, .qa/pr-1240.md paso 7): tecleando la
// fecha de hoy el panel guardaba; el mínimo solo lo ponía el selector.
describe('#1236 la primera entrega no puede ser antes de mañana', () => {
  const lunes10am = new Date('2026-12-14T15:00:00Z') // lunes 14-dic, 10 a. m. Bogotá
  it('rechaza hoy y días pasados; acepta mañana y después', () => {
    expect(primeraEntregaPermitida('2026-12-14', lunes10am)).toBe(false)
    expect(primeraEntregaPermitida('2026-12-01', lunes10am)).toBe(false)
    expect(primeraEntregaPermitida('2026-12-15', lunes10am)).toBe(true)
    expect(primeraEntregaPermitida('2027-01-04', lunes10am)).toBe(true)
  })
  it('si mañana es domingo, elegir ese domingo vale (pasa al lunes) pero hoy sábado no', () => {
    const sabado = new Date('2026-12-19T15:00:00Z')
    expect(primeraEntregaPermitida('2026-12-20', sabado)).toBe(true)
    expect(primeraEntregaPermitida('2026-12-19', sabado)).toBe(false)
  })
  it('fecha vacía o mal formada no se permite', () => {
    expect(primeraEntregaPermitida('', lunes10am)).toBe(false)
    expect(primeraEntregaPermitida('14/12/2026', lunes10am)).toBe(false)
  })
})
