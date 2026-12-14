// @tests #1039 — Fiados muestra una fila por grupo de deuda (cada negocio y lo que la persona pide sin negocio),
// cada una con su propio «Registrar pago». El titular sigue visible con su total para no esconder la deuda.
import { describe, it, expect } from 'vitest'
import { filasFiados, resumenFiados, clienteTieneCartera, coincideGrupoSolicitado } from '../fiados-table'
import { SIN_NEGOCIO } from '@/lib/fiados-cobro'
import type { Pedido } from '../types'

const ped = (id: string, clienteId: string, negocioId: string | null, deuda: number, fecha: string): Pedido => ({
  id, numero: Number(id.replace(/\D/g, '')) || 1, clienteId, nombreCli: 'Juan Pérez', telefonoCli: '3000000000',
  negocioId, nombreNegocioCli: negocioId ? `Negocio ${negocioId}` : null,
  estadoEntrega: 'ENTREGADO', fecha, total: deuda, saldo: deuda, totalPagado: 0, exigible: deuda,
} as unknown as Pedido)

const juan = [
  ped('p1', 'juan', null, 12000, '2026-12-01T15:00:00.000Z'),
  ped('p2', 'juan', 'tienda', 20000, '2026-12-03T15:00:00.000Z'),
  ped('p3', 'juan', 'tienda', 25000, '2026-12-08T15:00:00.000Z'),
  ped('p4', 'ana', null, 5000, '2026-12-09T15:00:00.000Z'),
]

describe('#1039 filasFiados: una fila por grupo de deuda', () => {
  it('separa la tienda y lo pedido sin negocio de la misma persona', () => {
    const filas = filasFiados(juan, 'todos').filter(f => f.clienteId === 'juan')
    expect(filas).toHaveLength(2)
    const tienda = filas.find(f => f.negocioId === 'tienda')!
    const casa = filas.find(f => f.negocioId == null)!
    expect(tienda.deuda).toBe(45000)
    expect(tienda.nombreNegocioCli).toBe('Negocio tienda')
    expect(tienda.pedidos.map(p => p.id)).toEqual(['p2', 'p3'])
    expect(casa.deuda).toBe(12000)
    expect(casa.nombreNegocioCli ?? null).toBeNull()
    expect(casa.pedidos.map(p => p.id)).toEqual(['p1'])
    expect(tienda.grupoKey).not.toBe(casa.grupoKey)
  })

  it('cada fila lleva el total del titular y en cuántos grupos debe', () => {
    const filas = filasFiados(juan, 'todos')
    for (const f of filas.filter(x => x.clienteId === 'juan')) {
      expect(f.deudaTitular).toBe(57000)
      expect(f.gruposTitular).toBe(2)
    }
    const ana = filas.find(f => f.clienteId === 'ana')!
    expect(ana.deudaTitular).toBe(5000)
    expect(ana.gruposTitular).toBe(1)
  })

  it('el resumen cuenta deudas y personas por separado sin cambiar el total', () => {
    expect(resumenFiados(filasFiados(juan, 'todos'))).toEqual({ total: 62000, deudas: 3, clientes: 2, pedidos: 4 })
  })

  it('la cartera del cliente sigue siendo por persona', () => {
    expect(clienteTieneCartera(juan, 'juan')).toBe(true)
  })

  it('el enlace a un grupo filtra solo esa fila; sin grupo en el enlace se ven todas las del cliente', () => {
    const filas = filasFiados(juan, 'todos')
    const visibles = (cliente: string | null, negocio: string | null) => filas.filter(f => coincideGrupoSolicitado(f, cliente, negocio)).map(f => f.grupoKey)
    expect(visibles('juan', 'tienda')).toEqual([filas.find(f => f.negocioId === 'tienda')!.grupoKey])
    expect(visibles('juan', SIN_NEGOCIO)).toEqual([filas.find(f => f.clienteId === 'juan' && f.negocioId == null)!.grupoKey])
    expect(visibles('juan', null)).toHaveLength(2)
    expect(visibles(null, null)).toHaveLength(3)
  })
})

describe('#1039 etiquetaGrupo: cómo se nombra cada fila al cobrar', () => {
  it('negocio por su nombre; sin negocio con la aclaración solo si la persona también debe en un negocio', async () => {
    const { etiquetaGrupo } = await import('../fiados-table')
    const filas = filasFiados(juan, 'todos')
    expect(etiquetaGrupo(filas.find(f => f.negocioId === 'tienda')!)).toBe('Negocio tienda')
    expect(etiquetaGrupo(filas.find(f => f.clienteId === 'juan' && f.negocioId == null)!)).toBe('Juan Pérez (sin negocio)')
    expect(etiquetaGrupo(filas.find(f => f.clienteId === 'ana')!)).toBe('Juan Pérez')
  })
})
