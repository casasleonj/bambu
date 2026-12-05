// @vitest-environment jsdom
// @tests #865 D10 — diálogo Renovar promesa
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RenovarPromesaDialog, limitesRenovacion } from '../renovar-promesa-dialog'
import type { Pedido } from '../types'

const DIA = 86_400_000
const fecha = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const pedido = (promesa: Date) => ({ id: 'p1', numero: 7, nombreCli: 'Cliente', promesaPagoFecha: promesa.toISOString() }) as unknown as Pedido

describe('limitesRenovacion', () => {
  it('máximo = vencimiento + 7 días; imposible si ya pasó ese tope', () => {
    const ahora = new Date('2026-12-05T15:00:00Z')
    expect(limitesRenovacion(new Date('2026-12-03T15:00:00Z'), ahora)).toEqual({ min: '2026-12-06', max: '2026-12-10', posible: true })
    expect(limitesRenovacion(new Date('2026-11-20T15:00:00Z'), ahora).posible).toBe(false)
  })
})

describe('RenovarPromesaDialog', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })

  it('exige fecha dentro del rango y motivo; envía y avisa el resultado', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }))
    const onCambio = vi.fn()
    render(<RenovarPromesaDialog pedido={pedido(new Date(Date.now() - 2 * DIA))} onClose={() => undefined} onCambio={onCambio} />)
    const boton = screen.getByRole('button', { name: 'Renovar promesa' })
    expect(boton).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Nueva fecha'), { target: { value: fecha(new Date(Date.now() + 3 * DIA)) } })
    expect(boton).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Motivo de la renovación'), { target: { value: 'Paga el viernes' } })
    expect(boton).toBeEnabled()
    fireEvent.click(boton)
    await screen.findByText(/La promesa se renovó/)
    expect(onCambio).toHaveBeenCalledOnce()
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ motivo: 'Paga el viernes' })
  })

  it('error del servidor: muestra el mensaje, no recarga y deja reintentar', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: { message: 'La promesa de este pedido ya se renovó una vez.' } }), { status: 409 }))
    const onCambio = vi.fn()
    render(<RenovarPromesaDialog pedido={pedido(new Date(Date.now() - 2 * DIA))} onClose={() => undefined} onCambio={onCambio} />)
    fireEvent.change(screen.getByLabelText('Nueva fecha'), { target: { value: fecha(new Date(Date.now() + 3 * DIA)) } })
    fireEvent.change(screen.getByLabelText('Motivo de la renovación'), { target: { value: 'otra vez' } })
    fireEvent.click(screen.getByRole('button', { name: 'Renovar promesa' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('ya se renovó una vez'))
    expect(onCambio).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('promesa vencida hace más de 7 días: avisa y no ofrece renovar', () => {
    render(<RenovarPromesaDialog pedido={pedido(new Date(Date.now() - 20 * DIA))} onClose={() => undefined} onCambio={() => undefined} />)
    expect(screen.getByRole('alert')).toHaveTextContent('ya no se puede renovar')
    expect(screen.queryByRole('button', { name: 'Renovar promesa' })).toBeNull()
  })
})
