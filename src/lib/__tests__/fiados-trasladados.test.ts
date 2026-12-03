// @tests #865 F3d — armado de la lista «Trasladados» de Fiados
import { describe, it, expect } from 'vitest'
import { armarTrasladados, type TrasladadoFila } from '../fiados-trasladados'

const fila = (pendiente: number): TrasladadoFila => ({
  createdAt: new Date('2026-12-01T15:00:00Z'), motivo: 'No se cobró en ruta', monto: 40000,
  pedido: { id: 'p1', numero: 120, fecha: new Date('2026-11-20T15:00:00Z'), total: 60000, cliente: { nombre: 'Ana', apellido: null } },
  trabajador: { id: 't1', nombre: 'Luis' },
  deuda: { montoPendiente: pendiente },
  actor: { nombre: 'Admin', apellido: 'Uno', username: 'admin' },
  autorizador: { nombre: 'Admin', apellido: 'Uno', username: 'admin' },
})

describe('armarTrasladados', () => {
  it('convierte importes a número y arma los nombres', () => {
    const [x] = armarTrasladados([fila(25000)])
    expect(x).toMatchObject({ pedidoId: 'p1', numero: 120, cliente: 'Ana', trabajador: 'Luis', monto: 40000, pendiente: 25000, saldada: false, registradoPor: 'Admin Uno' })
  })
  it('marca saldada cuando no queda pendiente', () => {
    expect(armarTrasladados([fila(0)])[0].saldada).toBe(true)
  })
})
