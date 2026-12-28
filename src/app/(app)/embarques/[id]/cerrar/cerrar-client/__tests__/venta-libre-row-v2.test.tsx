// @tests #447 Fase A — venta libre del cierre V2: buscador de pedidos, venta al paso, total y saldo.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { VentaLibreRowV2 } from '../venta-libre-row-v2'
import type { VentaLibre, PagoItem } from '../types'
import { CONSUMIDOR_FINAL_ID } from '../cierre-logic'

vi.mock('@/hooks/use-productos-domicilio', () => ({
  useProductosDomicilio: () => ({
    productos: [
      { codigo: 'PACA_AGUA', nombre: 'Paca de agua', aplicaDomicilio: true, sobreCostoDomicilio: 0 },
      { codigo: 'BOTELLON', nombre: 'Botellón', aplicaDomicilio: true, sobreCostoDomicilio: 0 },
    ],
    loading: false,
  }),
}))

vi.mock('@/hooks/use-cliente-search', () => ({
  useClienteSearch: (term: string) => ({
    resultados: term.trim() === 'tienda' ? [{ id: 'c7', nombre: 'Jorge', telefono: '3001112222', negocios: [{ id: 'shop7', nombre: 'Tienda Azul' }] }] : term.trim().length >= 2
      ? [{ id: 'c9', nombre: 'Ana', apellido: 'Ruiz', telefono: '3001112222', bloqueado: true, saldoPendiente: 5000 }]
      : [],
    buscando: false,
    error: false,
    reintentar: () => undefined,
  }),
}))

const vacia: VentaLibre = {
  clienteId: CONSUMIDOR_FINAL_ID, clienteNombre: '', anonima: true, cPacaAgua: 0, cPacaHielo: 0, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0,
  pagos: [], obs: '',
}

function Harness({ precioPendiente = false, precioError = false, puedeDeclararFecha = true }: { precioPendiente?: boolean; precioError?: boolean; puedeDeclararFecha?: boolean } = {}) {
  const [v, setV] = useState<VentaLibre>(vacia)
  return (
    <VentaLibreRowV2
      venta={v}
      index={0}
      clientes={[]}
      precios={{ PACA_AGUA: 3000 }}
      puedeDeclararFecha={puedeDeclararFecha}
      precioPendiente={precioPendiente}
      precioError={precioError}
      onUpdate={(_, f, val) => setV((p) => ({ ...p, [f]: val }))}
      onAgregarPago={() => setV((p) => ({ ...p, pagos: [...p.pagos, { metodo: 'EFECTIVO', monto: 0 } as PagoItem] }))}
      onEliminarPago={(_, i) => setV((p) => ({ ...p, pagos: p.pagos.filter((_x, k) => k !== i) }))}
      onUpdatePago={(_, i, f, val) => setV((p) => ({ ...p, pagos: p.pagos.map((x, k) => (k === i ? { ...x, [f]: val } : x)) }))}
      onRemove={() => undefined}
    />
  )
}

describe('VentaLibreRowV2', () => {
  it('la selección de tienda muestra la tienda y no reemplaza silenciosamente al titular', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Añadir cliente (opcional)' }))
    fireEvent.change(screen.getByLabelText('¿A quién se le vendió?'), { target: { value: 'tienda' } })
    fireEvent.click(screen.getByTestId('cliente-search-result'))
    const opcion = screen.queryByRole('button', { name: 'Tienda Azul' })
    if (opcion) fireEvent.click(opcion)
    expect(screen.getByText('Tienda Azul')).toBeInTheDocument()
    expect(screen.getByText('Jorge')).toBeInTheDocument()
  })

  it('no anuncia cero ni deja cobrar el total si el precio no se verificó', () => {
    render(<Harness precioPendiente precioError puedeDeclararFecha={false} />)
    fireEvent.change(screen.getByLabelText('Paca de agua'), { target: { value: '2' } })
    expect(screen.getByTestId('vl-total')).toHaveTextContent('Por verificar')
    expect(screen.queryByTestId('vl-cobrar-total')).not.toBeInTheDocument()
    // El pago físico se puede anotar sin inventar una tarifa ni darlo por confirmado.
    fireEvent.click(screen.getByRole('button', { name: /efectivo/i }))
    fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: { value: '3000' } })
    expect(screen.getByTestId('vl-total')).toHaveTextContent('Por verificar')
    expect(screen.getByRole('button', { name: 'Editar importe EFECTIVO' })).toHaveTextContent('3,000')
    expect(screen.queryByTestId('vl-fecha-declarada-0')).not.toBeInTheDocument()
  })

  it('usa el buscador de pedidos: muestra bloqueo y deuda, y al elegir marca al cliente bloqueado', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Añadir cliente (opcional)' }))
    fireEvent.change(screen.getByLabelText('¿A quién se le vendió?'), { target: { value: 'ana' } })
    expect(screen.getByTestId('cliente-search-bloqueado')).toBeInTheDocument()
    expect(screen.getByTestId('cliente-search-deuda')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('cliente-search-result'))
    expect(screen.getByText('Ana Ruiz')).toBeInTheDocument()
    expect(screen.getByText(/Cliente bloqueado/)).toBeInTheDocument()
  })

  it('cliente bloqueado con saldo: explica el bloqueo; pagando completo queda válido', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Añadir cliente (opcional)' }))
    fireEvent.change(screen.getByLabelText('¿A quién se le vendió?'), { target: { value: 'ana' } })
    fireEvent.click(screen.getByTestId('cliente-search-result'))
    fireEvent.change(screen.getByLabelText('Paca de agua'), { target: { value: '2' } })
    expect(screen.getByTestId('vl-motivos')).toHaveTextContent(/bloqueado/)
    fireEvent.click(screen.getByTestId('vl-cobrar-total'))
    expect(screen.queryByTestId('vl-motivos')).toBeNull()
    expect(screen.getByTestId('vl-saldo')).toHaveTextContent('Pagado completo')
  })

  it('venta al paso: sin pago completo se bloquea; con el total cobrado se permite', () => {
    render(<Harness />)
    expect(screen.getByRole('button', { name: 'Añadir cliente (opcional)' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Paca de agua'), { target: { value: '2' } })
    expect(screen.getByTestId('vl-motivos')).toHaveTextContent(/pago completo/)
    fireEvent.click(screen.getByTestId('vl-cobrar-total'))
    expect(screen.queryByTestId('vl-motivos')).toBeNull()
  })

  it('#630 B1b: fecha desconocida por defecto, día declarado y error en hora', () => {
    render(<Harness />)
    const control = screen.getByTestId('vl-fecha-declarada-0')
    expect(control).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cuándo ocurrió esta venta/i }))
    fireEvent.click(screen.getByLabelText('Conozco el día'))
    expect(screen.getByLabelText('Día de la venta (declarado)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Día de la venta (declarado)'), { target: { value: '2026-11-20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar declaración' }))
    expect(screen.getByRole('status')).toHaveTextContent('Se guardará únicamente')
    fireEvent.click(screen.getByLabelText('Conozco día y hora'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar declaración' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/hora válida/)
    fireEvent.change(screen.getByLabelText('Hora declarada'), { target: { value: '23:58' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar declaración' }))
    expect(screen.getByRole('status')).toHaveTextContent(/Se guardará únicamente/)
    fireEvent.click(screen.getByLabelText('No conozco el momento'))
    expect(screen.queryByLabelText('Día de la venta (declarado)')).not.toBeInTheDocument()
  })

  it('con cliente y saldo muestra «fiado de X»; sin productos pero con pago lo marca', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Añadir cliente (opcional)' }))
    fireEvent.change(screen.getByLabelText('¿A quién se le vendió?'), { target: { value: 'ana' } })
    fireEvent.click(screen.getByTestId('cliente-search-result'))
    fireEvent.click(screen.getByRole('button', { name: /efectivo/i }))
    fireEvent.change(screen.getByLabelText('Monto cobrado'), { target: { value: '1000' } })
    expect(screen.getByTestId('vl-motivos')).toHaveTextContent(/pago sin productos/)
  })
})
