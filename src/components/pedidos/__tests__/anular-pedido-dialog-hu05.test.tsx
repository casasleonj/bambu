// @vitest-environment jsdom
// @tests #1029 HU-05 — ventana de anular: revisa el impacto antes, exige la decisión de comisión y respeta roles.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { AnularPedidoDialog, diaCorto, fraseNoCorresponde } from '../anular-pedido-dialog'

const fila = (o: Record<string, unknown> = {}) => ({
  trabajadorId: 't1', nombre: 'Sergio', dia: '2026-12-15', antes: 21000, despues: 18000, comision: 3000,
  pagadoCaja: 21000, enNomina: false, pendienteAntes: 0, pendienteDespues: 0, sobrepago: 3000, ...o,
})
const impacto = (o: Record<string, unknown> = {}) => ({ diasCerrados: [], comision: [fila()], token: 'tok-1', requiereRevision: true, puedeAnular: true, ...o })

function servidor(datos: unknown, ok = true) {
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(
    String(url).includes('/anular/impacto')
      ? { ok, json: async () => ({ success: ok, data: datos }) }
      : { ok: false, json: async () => null },
  )))
}

describe('AnularPedidoDialog (#1029 HU-05)', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => cleanup())

  it('mientras revisa, lo dice y no deja confirmar', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    expect(screen.getByTestId('anular-cargando').textContent).toContain('Revisando qué afecta esta anulación')
    expect(screen.queryByTestId('anular-confirmar')).toBeNull()
  })

  it('con comisión ya pagada: «Sí, anular» queda apagado hasta elegir; manda decisión, motivo y huella', async () => {
    servidor(impacto())
    const onConfirm = vi.fn()
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={onConfirm} />)
    await waitFor(() => expect(screen.getByTestId('anular-comision')).toBeTruthy())
    expect(screen.getByTestId('anular-comision').textContent).toMatch(/Sergio ganó \$\s?3\.000 por este pedido \(martes 15 dic\)\. Ya se le pagó\./)
    const boton = screen.getByTestId('anular-confirmar') as HTMLButtonElement
    fireEvent.change(screen.getByTestId('anular-motivo'), { target: { value: 'Cliente devolvió' } })
    expect(boton.disabled).toBe(true)
    expect(screen.getByText('Elige si la comisión le corresponde.')).toBeTruthy()
    fireEvent.click(screen.getByTestId('anular-no-corresponde'))
    expect(boton.disabled).toBe(false)
    expect(screen.getByText(/para revisar en Nómina$/)).toBeTruthy()
    fireEvent.click(boton)
    expect(onConfirm).toHaveBeenCalledWith({ motivo: 'Cliente devolvió', decisionComision: 'NO_CORRESPONDE', impactoToken: 'tok-1' })
  })

  it('sin motivo no confirma aunque haya decisión', async () => {
    servidor(impacto())
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    await waitFor(() => screen.getByTestId('anular-conserva'))
    fireEvent.click(screen.getByTestId('anular-conserva'))
    expect((screen.getByTestId('anular-confirmar') as HTMLButtonElement).disabled).toBe(true)
  })

  it('asistente: explica por qué no puede y solo ofrece «Entendido»', async () => {
    servidor(impacto({ puedeAnular: false }))
    const onCancel = vi.fn()
    render(<AnularPedidoDialog pedidoId="p1" onCancel={onCancel} onConfirm={vi.fn()} />)
    await waitFor(() => screen.getByTestId('anular-solo-admin'))
    expect(screen.getByTestId('anular-solo-admin').textContent).toContain('Solo un administrador puede anularlo')
    expect(screen.queryByTestId('anular-confirmar')).toBeNull()
    fireEvent.click(screen.getByText('Entendido'))
    expect(onCancel).toHaveBeenCalled()
  })

  it('conciliación histórica: explica el bloqueo incluso para ADMIN y no ofrece confirmar', async () => {
    servidor(impacto({ puedeAnular: false, comision: [], diasCerrados: [], motivoBloqueo: 'Este pedido tiene una conciliación histórica. Revisa primero la conciliación.' }))
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    await waitFor(() => screen.getByTestId('anular-solo-admin'))
    expect(screen.getByTestId('anular-solo-admin').textContent).toContain('conciliación histórica')
    expect(screen.queryByTestId('anular-confirmar')).toBeNull()
    expect(screen.getByText('Entendido')).toBeTruthy()
  })
  it('día cerrado sin comisión: avisa que el cierre guardado no cambia y no pide decisión', async () => {
    servidor(impacto({ comision: [], diasCerrados: ['2026-12-02'] }))
    const onConfirm = vi.fn()
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={onConfirm} />)
    await waitFor(() => screen.getByTestId('anular-dia-cerrado'))
    expect(screen.getByTestId('anular-dia-cerrado').textContent).toContain('Ese cierre guardado no cambia')
    expect(screen.queryByTestId('anular-comision')).toBeNull()
    fireEvent.change(screen.getByTestId('anular-motivo'), { target: { value: 'Duplicado' } })
    fireEvent.click(screen.getByTestId('anular-confirmar'))
    expect(onConfirm).toHaveBeenCalledWith({ motivo: 'Duplicado', impactoToken: 'tok-1' })
  })

  it('si el servidor falla, lo dice y deja reintentar', async () => {
    servidor(null, false)
    render(<AnularPedidoDialog pedidoId="p1" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    await waitFor(() => screen.getByTestId('anular-error'))
    expect(screen.getByTestId('anular-error').textContent).toContain('No pude revisar qué afecta esta anulación')
    servidor(impacto({ comision: [], requiereRevision: false }))
    fireEvent.click(screen.getByText('Reintentar'))
    await waitFor(() => screen.getByTestId('anular-motivo'))
  })

  it('muestra el aviso de que algo cambió al confirmar', async () => {
    servidor(impacto())
    render(<AnularPedidoDialog pedidoId="p1" aviso="Algo cambió mientras revisabas" onCancel={vi.fn()} onConfirm={vi.fn()} />)
    expect(screen.getByTestId('anular-aviso-cambio').textContent).toBe('Algo cambió mientras revisabas')
  })

  it('frases: sin pagar baja lo pendiente; pagado queda para revisar; fechas en palabras', () => {
    expect(fraseNoCorresponde(fila({ sobrepago: 0, pendienteAntes: 21000, pendienteDespues: 18000 }))).toContain('baja de')
    expect(fraseNoCorresponde(fila())).toContain('quedan para revisar en Nómina. Su próximo pago no cambia.')
    expect(diaCorto('2026-12-15')).toMatch(/^martes 15 dic/)
  })
})
