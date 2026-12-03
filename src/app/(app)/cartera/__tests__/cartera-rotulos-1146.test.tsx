// #1146 — La pantalla decía «Cartera» y mostraba solo abonos: un flujo presentado
// con el nombre de un saldo. «Lo que nos deben» y «lo que ya entró» son dos cosas.
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import CarteraClient from '@/app/(app)/cartera/cartera-client'

// Respuesta del endpoint real: la pantalla solo lista cobros recibidos.
const respuesta = {
  data: [
    { id: 'a1', numero: 'AB-1', monto: 50000, montoNeto: 50000, fecha: '2026-12-01T10:00:00Z',
      metodoPago: 'EFECTIVO', cliente: { nombre: 'Germain' }, factura: { numero: 'F-1' } },
  ],
  total: 1, page: 1, pageSize: 20, totalPages: 1,
  totales: { totalNeto: 50000, carteraRecuperada: 50000, clasificacionDisponible: true, count: 1 },
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => respuesta })))
})

describe('#1146 · la pantalla dice qué cifra muestra', () => {
  it('el título no promete «Cartera» a secas: dice que son cobros recibidos', () => {
    render(<CarteraClient />)
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1.textContent).toContain('Cobros recibidos')
  })

  it('aclara en pantalla que no es lo que te deben hoy', async () => {
    render(<CarteraClient />)
    const nota = screen.getByTestId('cartera-que-es')
    // Un usuario no técnico tiene que poder distinguir saldo de flujo sin preguntar.
    expect(nota.textContent).toMatch(/ya entraron/i)
    expect(nota.textContent).toMatch(/no es lo que te deben/i)
  })

  it('el total se rotula como dinero que ya entró, no como «Total neto» a secas', async () => {
    render(<CarteraClient />)
    await waitFor(() => expect(screen.getByText(/Recuperado en el filtro/i)).toBeTruthy())
    expect(screen.getByText(/dinero que ya entró/i)).toBeTruthy()
  })

  it('sigue mostrando los cobros: el cambio es de rótulo, no de datos', async () => {
    render(<CarteraClient />)
    // Se renderiza dos veces a propósito (tarjetas en móvil, tabla en escritorio),
    // así que ambas vistas deben tener el cobro.
    await waitFor(() => expect(screen.getAllByText('AB-1').length).toBeGreaterThan(0))
    expect(screen.getAllByText('Germain').length).toBeGreaterThan(0)
  })
})
