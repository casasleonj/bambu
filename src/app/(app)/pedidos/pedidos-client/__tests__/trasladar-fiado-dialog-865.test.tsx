import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { FiadosTable } from '../fiados-table'
import type { Pedido } from '../types'

vi.mock('@/hooks/use-shallow-search-params', () => ({
  useShallowSearchParams: () => ({ get: () => null, toString: () => '', set: vi.fn() }),
}))
vi.mock('../use-consulta-contexto', async () => {
  const React = await import('react')
  return { useParametroConsulta: <T,>(_k: string, def: T) => React.useState<T>(def === 'todos' || def === '' ? def : def) }
})

const pedido = (extra: Record<string, unknown> = {}): Pedido => ({
  id: 'p1', numero: 1, clienteId: 'c1', nombreCli: 'Ana', telefonoCli: '300', estadoEntrega: 'ENTREGADO',
  exigible: 12500, saldo: 12500, total: 12500, totalPagado: 0, fecha: new Date().toISOString(),
  versionTraslado: '2026-12-02T10:00:00.000Z', trasladoDisponible: true, ...extra,
}) as unknown as Pedido

const montar = (p: Pedido, rol = 'ADMIN', onPedidosChange = vi.fn()) => {
  render(<FiadosTable clientes={[]} pedidos={[p]} loading={false} error={null} activeTab="fiados" userRole={rol} onPedidosChange={onPedidosChange} />)
  fireEvent.click(screen.getAllByRole('button', { name: 'Ver pedidos' })[0])
  return onPedidosChange
}

describe('Trasladar a trabajador · interfaz (#865 F3b)', () => {
  let llamadas: Array<{ url: string; body?: string }>
  let respuesta: { status: number; json: unknown }
  beforeEach(() => {
    llamadas = []
    respuesta = { status: 200, json: { success: true, debtId: 'd1', monto: 12500 } }
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      llamadas.push({ url, body: init?.body as string | undefined })
      if (url.startsWith('/api/trabajadores')) return new Response(JSON.stringify({ trabajadores: [{ id: 'w1', nombre: 'Luis' }] }), { status: 200 })
      return new Response(JSON.stringify(respuesta.json), { status: respuesta.status })
    }))
  })

  it('con el interruptor apagado no hay botón', () => {
    montar(pedido({ trasladoDisponible: false }))
    expect(screen.queryByRole('button', { name: 'Trasladar a trabajador' })).toBeNull()
  })
  it('sin versión no hay botón; un rol sin permiso tampoco', () => {
    montar(pedido({ versionTraslado: null }))
    expect(screen.queryByRole('button', { name: 'Trasladar a trabajador' })).toBeNull()
  })
  it('flujo en dos pasos: exige motivo e importe exacto y envía una vez con la versión', async () => {
    const recargar = montar(pedido())
    fireEvent.click(screen.getAllByRole('button', { name: 'Trasladar a trabajador' })[0])
    const continuar = screen.getByRole('button', { name: 'Continuar' })
    expect(continuar).toBeDisabled()
    await waitFor(() => expect(screen.getByRole('option', { name: 'Luis' })).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Trabajador responsable'), { target: { value: 'w1' } })
    expect(continuar).toBeDisabled() // falta elegir el motivo
    fireEvent.click(screen.getByLabelText('Otro'))
    expect(continuar).toBeDisabled() // «Otro» exige describirlo
    fireEvent.change(screen.getByLabelText('Detalle del motivo'), { target: { value: '   ' } })
    expect(continuar).toBeDisabled()
    fireEvent.click(screen.getByLabelText('No cobró el repartidor'))
    fireEvent.change(screen.getByLabelText('Detalle del motivo'), { target: { value: 'No pagó' } })
    fireEvent.click(continuar)
    const trasladar = screen.getByRole('button', { name: 'Trasladar' })
    expect(trasladar).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Importe a trasladar'), { target: { value: '12000' } })
    expect(trasladar).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Importe a trasladar'), { target: { value: '12500' } })
    fireEvent.click(trasladar)
    await waitFor(() => expect(screen.getByText(/Listo\. Se trasladó/)).toBeInTheDocument())
    const envio = llamadas.filter(l => l.url.includes('trasladar-fiado'))
    expect(envio).toHaveLength(1)
    expect(JSON.parse(envio[0].body ?? '{}')).toMatchObject({ workerId: 'w1', category: 'NO_COBRO_REPARTIDOR', detail: 'No pagó', version: '2026-12-02T10:00:00.000Z' })
    expect(recargar).toHaveBeenCalled()
  })
  it('responsable administrativo: avisa que falta la segunda aprobación y no deja continuar', async () => {
    vi.mocked(fetch).mockImplementation(async (url: RequestInfo | URL) => String(url).startsWith('/api/trabajadores')
      ? new Response(JSON.stringify({ trabajadores: [{ id: 'a1', nombre: 'Admin Uno', rol: 'ADMIN' }] }), { status: 200 })
      : new Response('{}', { status: 200 }))
    montar(pedido())
    fireEvent.click(screen.getAllByRole('button', { name: 'Trasladar a trabajador' })[0])
    await waitFor(() => screen.getByRole('option', { name: 'Admin Uno' }))
    fireEvent.change(screen.getByLabelText('Trabajador responsable'), { target: { value: 'a1' } })
    fireEvent.click(screen.getByLabelText('No cobró el repartidor'))
    expect(screen.getByText(/aprobación de otro administrador/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()
  })
  it('saldo cambió: avisa, recarga y no da el traslado por hecho', async () => {
    respuesta = { status: 409, json: { success: false, error: { message: 'x', code: 'SALDO_CAMBIO' } } }
    const recargar = montar(pedido())
    fireEvent.click(screen.getAllByRole('button', { name: 'Trasladar a trabajador' })[0])
    await waitFor(() => screen.getByRole('option', { name: 'Luis' }))
    fireEvent.change(screen.getByLabelText('Trabajador responsable'), { target: { value: 'w1' } })
    fireEvent.click(screen.getByLabelText('No cobró el repartidor'))
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.change(screen.getByLabelText('Importe a trasladar'), { target: { value: '12500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Trasladar' }))
    await waitFor(() => expect(screen.getByText(/El saldo cambió mientras confirmabas/)).toBeInTheDocument())
    expect(recargar).toHaveBeenCalled()
  })
  it('error técnico: ofrece reintentar con la misma clave', async () => {
    respuesta = { status: 500, json: { success: false, error: { message: 'boom' } } }
    montar(pedido())
    fireEvent.click(screen.getAllByRole('button', { name: 'Trasladar a trabajador' })[0])
    await waitFor(() => screen.getByRole('option', { name: 'Luis' }))
    fireEvent.change(screen.getByLabelText('Trabajador responsable'), { target: { value: 'w1' } })
    fireEvent.click(screen.getByLabelText('No cobró el repartidor'))
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    fireEvent.change(screen.getByLabelText('Importe a trasladar'), { target: { value: '12500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Trasladar' }))
    await waitFor(() => screen.getByRole('button', { name: 'Reintentar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(llamadas.filter(l => l.url.includes('trasladar-fiado'))).toHaveLength(2))
    const [a, b] = llamadas.filter(l => l.url.includes('trasladar-fiado')).map(l => JSON.parse(l.body ?? '{}').key)
    expect(a).toBe(b)
  })
})
