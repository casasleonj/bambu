import { describe, expect, it } from 'vitest'
import { cambiosMonetariosGastos, huellaEfectivoCierre } from '../cierre-huella-efectivo'
const base = { fecha: '2026-12-24', base: { valor: 50000, actualizadaAt: '2026-12-24T12:00:00Z' }, pagos: [], abonos: [], correcciones: [], abonosDeuda: [], gastos: [], comisiones: [] }
const pago = (id: string, monto: number, metodo = 'EFECTIVO') => ({ id, monto, metodo, recibidoPorId: null, createdAt: '2026-12-24T12:00:00Z' })
describe('#1029 huella monetaria', () => {
  it('conserva la huella ante pagos digitales y orden diferente', () => {
    const p = pago('p1', 5000), q = pago('p2', 2000)
    expect(huellaEfectivoCierre({ ...base, pagos: [p, q] })).toBe(huellaEfectivoCierre({ ...base, pagos: [q, pago('digital', 7000, 'NEQUI'), p] }))
  })
  it('dos movimientos de igual monto y signo contrario cambian huella', () => {
    expect(huellaEfectivoCierre(base)).not.toBe(huellaEfectivoCierre({
      ...base, pagos: [pago('p1', 60600)], gastos: [{ id: 'g1', monto: 60600, metodoPago: 'EFECTIVO', fecha: '2026-12-24T12:00:00Z' }],
    }))
  })
  it('una base modificada y devuelta a igual importe no es el mismo corte', () => {
    expect(huellaEfectivoCierre(base)).not.toBe(huellaEfectivoCierre({ ...base, base: { ...base.base, actualizadaAt: '2026-12-24T13:00:00Z' } }))
  })
  it('edición de nota no invalida; cambiar y revertir el importe conserva hechos monetarios', () => {
    const cambio = (id: string, antes: number, despues: number, medio = 'EFECTIVO') => ({ id, datos: JSON.stringify({ antes: { monto: antes, metodoPago: medio, notas: 'a' }, despues: { monto: despues, metodoPago: medio, notas: 'b' } }) })
    const cambios = cambiosMonetariosGastos([cambio('nota', 100, 100), cambio('salida',100,200), cambio('reversa',200,100), cambio('digital',10,20,'NEQUI')])
    expect(cambios).toEqual(['salida','reversa'])
    expect(huellaEfectivoCierre({...base, cambiosGastos:cambios})).not.toBe(huellaEfectivoCierre(base))
  })

  it('pagos de comisión en efectivo representan lo entregado, no la tarifa pendiente ni pago digital', () => {
    const c = { id: 'c1', metodo: 'EFECTIVO', monto: 60600, descuentoDeuda: 0, entregado: 60600, registradoAt: '2026-12-24T12:00:00Z', fechaPagoReal:'2026-12-24' }
    expect(huellaEfectivoCierre(base)).not.toBe(huellaEfectivoCierre({ ...base, comisiones: [c] }))
    expect(huellaEfectivoCierre(base)).toBe(huellaEfectivoCierre({ ...base, comisiones: [{...c, metodo:'NEQUI'}] }))
  })
})

it('excluye gasto externo y conserva huella tras editarlo; reclasificación a efectivo sí invalida', () => {
  const externo = { id: 'g', monto: 2300, metodoPago: 'FUERA_DE_CAJA', fecha: '2026-12-24T12:00:00Z' }
  expect(huellaEfectivoCierre({ ...base, gastos: [externo] })).toBe(huellaEfectivoCierre(base))
  const crudo = { ...externo, metodoPago: null, fueraDeCaja: true }
  expect(huellaEfectivoCierre({ ...base, gastos: [crudo] })).toBe(huellaEfectivoCierre(base))
  const movimiento = (id: string, antes: string, despues: string) => ({ id, datos: JSON.stringify({ antes: { metodoPago: antes, monto: 2300 }, despues: { metodoPago: despues, monto: 2300 } }) })
  expect(cambiosMonetariosGastos([movimiento('digital', 'FUERA_DE_CAJA', 'NEQUI'), movimiento('caja', 'FUERA_DE_CAJA', 'EFECTIVO'), movimiento('externo', 'EFECTIVO', 'FUERA_DE_CAJA')])).toEqual(['caja', 'externo'])
  expect(cambiosMonetariosGastos([{ id: 'externo-crudo', datos: JSON.stringify({ antes: { metodoPago: null, fueraDeCaja: true, monto: 2300 }, despues: { metodoPago: null, fueraDeCaja: true, monto: 3000 } }) }])).toEqual([])
})
