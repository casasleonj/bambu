import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DeudaLista } from '../deuda-lista'
import type { DeudaItem, DeudasTrabajador } from '@/lib/deuda-trabajador-resumen'

const item = (extra: Partial<DeudaItem>): DeudaItem => ({
  id: 'd1', origen: 'DEUDA', fecha: '2026-12-02T15:00:00.000Z', concepto: 'Fiado no cobrado', detalle: '',
  pedido: { id: 'p1', numero: 7, cliente: 'Ana' }, total: 10000, pendiente: 10000, ...extra,
})
const datos = (items: DeudaItem[]): DeudasTrabajador => ({ items, totalPendiente: 10000, cantidad: items.length })
const montar = (d: DeudasTrabajador) => render(<DeudaLista estado="ok" datos={d} onReintentar={() => undefined} />)

describe('DeudaLista · origen del traslado (#865 F3c)', () => {
  it('muestra quién registró, quién autorizó y el motivo', () => {
    montar(datos([item({ traslado: { fecha: '2026-12-02T15:00:00.000Z', motivo: 'No pagó', registradoPor: 'Rosa', autorizadoPor: 'Admin' } })]))
    expect(screen.getAllByTestId('deuda-origen')[0]).toHaveTextContent('la registró Rosa, la autorizó Admin')
    expect(screen.getAllByTestId('deuda-origen')[0]).toHaveTextContent('Motivo: No pagó')
  })
  it('fiado antiguo sin traslado: «Sin origen registrado»', () => {
    montar(datos([item({ traslado: null })]))
    expect(screen.getAllByTestId('deuda-origen')[0]).toHaveTextContent('Sin origen registrado')
  })
  it('quien ve lo suyo (sin origen en la respuesta) no ve quién registró ni autorizó', () => {
    montar(datos([item({})]))
    expect(screen.queryByTestId('deuda-origen')).toBeNull()
    expect(screen.queryByText(/autorizó/)).toBeNull()
  })
  it('una deuda que no es fiado (préstamo) sin traslado no muestra el aviso', () => {
    montar(datos([item({ concepto: 'Préstamo', pedido: null, traslado: null })]))
    expect(screen.queryByTestId('deuda-origen')).toBeNull()
  })
})
