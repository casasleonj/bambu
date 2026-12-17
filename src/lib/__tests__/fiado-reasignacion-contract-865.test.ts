import { describe, expect, it } from 'vitest'
import { calcularReasignacionFiado865, proyectarExpedienteFiado865, type ExpedienteFiado865 } from '../fiado-reasignacion-contract'

const expediente = (): ExpedienteFiado865 => ({
  raizId: 'raiz', principal: 2000000,
  tramos: [
    { deudaId: 'raiz', trabajadorId: 'inactivo', original: 2000000, pendiente: 500000, recuperado: 500000 },
    { deudaId: 'hijo', trabajadorId: 'administrador', original: 1000000, pendiente: 1000000, recuperado: 0 },
  ],
  movimientos: [{ id: 'm1', origenId: 'raiz', destinoId: 'hijo', monto: 1000000 }],
})

describe('#865 responsabilidad económica, tramos y conservación', () => {
  it('separa abono real de traslado y no duplica el principal', () => {
    expect(proyectarExpedienteFiado865(expediente())).toMatchObject({
      principal: 2000000, pendiente: 1500000, recuperado: 500000, saldada: false,
      responsables: [{ trabajadorId: 'inactivo', pendiente: 500000 }, { trabajadorId: 'administrador', pendiente: 1000000 }],
    })
  })
  it('no declara saldada la raíz al trasladar todo su remanente', () => {
    const e = expediente()
    const tramos = e.tramos.map(t => t.deudaId === 'raiz' ? { ...t, pendiente: 0 } : t)
    expect(proyectarExpedienteFiado865({ ...e, tramos: [...tramos, {
      deudaId: 'otro', trabajadorId: 'administrador', original: 500000, pendiente: 500000, recuperado: 0,
    }], movimientos: [...e.movimientos, { id: 'm2', origenId: 'raiz', destinoId: 'otro', monto: 500000 }] }))
      .toMatchObject({ saldada: false, pendiente: 1500000, recuperado: 500000 })
  })
  it('calcula un traslado parcial sin cambiar recuperación ni saldo global', () => {
    expect(calcularReasignacionFiado865(expediente(), 'hijo', 'otro', 200000)).toEqual({
      origenPendiente: 800000, destinoOriginal: 200000, pendienteGlobal: 1500000, recuperadoGlobal: 500000,
    })
  })
  it('rechaza saldo ya recuperado, autorreenvío e importes inválidos', () => {
    for (const monto of [0, -1, 500001, 0.1, NaN, Infinity])
      expect(() => calcularReasignacionFiado865(expediente(), 'raiz', 'administrador', monto)).toThrow('REASIGNACION_865_INVALIDA')
    expect(() => calcularReasignacionFiado865(expediente(), 'raiz', 'inactivo', 1)).toThrow('REASIGNACION_865_INVALIDA')
    expect(() => calcularReasignacionFiado865(expediente(), 'ausente', 'otro', 1)).toThrow('REASIGNACION_865_INVALIDA')
  })
  it('rechaza un ajuste arbitrario del saldo, deuda huérfana o doble entrada', () => {
    const e = expediente()
    expect(() => proyectarExpedienteFiado865({ ...e, tramos: e.tramos.map(t => ({ ...t, pendiente: t.pendiente + 1 })) }))
      .toThrow('EXPEDIENTE_865_INCONSISTENTE')
    expect(() => proyectarExpedienteFiado865({ ...e, movimientos: [] })).toThrow('EXPEDIENTE_865_INCONSISTENTE')
    expect(() => proyectarExpedienteFiado865({ ...e, movimientos: [...e.movimientos, { ...e.movimientos[0], id: 'm2' }] }))
      .toThrow('EXPEDIENTE_865_INCONSISTENTE')
  })
  it('puede retornar a un trabajador anterior mediante un tramo nuevo, sin reescribir historia', () => {
    const e = expediente()
    const tramos = e.tramos.map(t => t.deudaId === 'hijo' ? { ...t, pendiente: 0 } : t)
    expect(proyectarExpedienteFiado865({ ...e, tramos: [...tramos, {
      deudaId: 'retorno', trabajadorId: 'inactivo', original: 1000000, pendiente: 1000000, recuperado: 0,
    }], movimientos: [...e.movimientos, { id: 'm2', origenId: 'hijo', destinoId: 'retorno', monto: 1000000 }] }))
      .toMatchObject({ pendiente: 1500000, recuperado: 500000, responsables: [
        { trabajadorId: 'inactivo', pendiente: 1500000 }, { trabajadorId: 'administrador', pendiente: 0 },
      ] })
  })
  it('rechaza ciclos desconectados y conserva un último centavo', () => {
    const e = expediente()
    expect(() => proyectarExpedienteFiado865({ ...e, tramos: [...e.tramos,
      { deudaId: 'a', trabajadorId: 'a', original: 1, pendiente: 0, recuperado: 0 },
      { deudaId: 'b', trabajadorId: 'b', original: 1, pendiente: 0, recuperado: 0 },
    ], movimientos: [...e.movimientos, { id: 'a', origenId: 'a', destinoId: 'b', monto: 1 },
      { id: 'b', origenId: 'b', destinoId: 'a', monto: 1 }] })).toThrow('EXPEDIENTE_865_INCONSISTENTE')
    expect(proyectarExpedienteFiado865({ raizId: 'r', principal: 1, tramos: [
      { deudaId: 'r', trabajadorId: 'w', original: 1, pendiente: 0, recuperado: 1 },
    ], movimientos: [] })).toMatchObject({ recuperado: 1, pendiente: 0, saldada: true })
  })
})
