// @tests #1222 fase 2 — «Entregar al encargado»: nadie escribe montos; el total sale de los cobros marcados.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CobroPostCierre, CobrosPostCierre } from '@/lib/cobros-post-cierre'
import { CobrosPostCierreLista } from '../cobros-post-cierre'
import { PorEntregarPorPersona } from '../entrega-encargado-dialog'

const toastOk = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastOk(...a), error: vi.fn() } }))

function fila(extra: Partial<CobroPostCierre>): CobroPostCierre {
  return {
    pagoId: 'p1', abonoId: null, ingresoSaldoFavorId: null, pedidoNumero: 812, cliente: 'Tienda La 15',
    metodo: 'EFECTIVO', monto: 20000, corregido: 0, esEfectivo: true, tipo: 'COBRO_ANTERIOR',
    registradoAt: '2026-03-24T23:30:00Z', recibidoPor: null, registradoPor: 'Juan', responsable: 'Juan',
    responsableClave: 'U:juan', neto: 20000, entrega: null, entregable: true, ...extra,
  }
}

const cobros: CobrosPostCierre = {
  filas: [
    fila({}),
    fila({ pagoId: null, abonoId: 'a1', pedidoNumero: 798, monto: 8000, neto: 8000, tipo: 'ABONO_CARTERA' }),
    fila({ pagoId: 'p3', pedidoNumero: 815, monto: 12000, neto: 12000, entregable: false,
      entrega: { entregaId: 'e1', encargado: 'Marta', at: '2026-03-25T00:10:00Z' } }),
    fila({ pagoId: 'p4', pedidoNumero: 790, metodo: 'NEQUI', esEfectivo: false, monto: 15000, neto: 15000, entregable: false }),
  ],
  totales: {
    efectivo: 40000, digital: 15000, credito: 0, cantidad: 4, entregado: 12000, porEntregar: 28000,
    porEntregarPorResponsable: [{ responsableClave: 'U:juan', responsable: 'Juan', total: 28000, cantidad: 2 }],
  },
}

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  toastOk.mockReset()
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.method) return { ok: true, status: 200, json: async () => ({ encargados: [{ id: 'u-marta', nombre: 'Marta' }] }) }
    return { ok: true, status: 201, json: async () => ({ entrega: { id: 'e2', total: 20000, cantidad: 1, encargado: 'Marta', at: '2026-03-25T00:20:00Z' } }) }
  })
  global.fetch = fetchMock as unknown as typeof fetch
})
afterEach(() => vi.restoreAllMocks())

const sin = (t: string | null) => (t ?? '').replace(/\s/g, ' ')

describe('#1222 fase 2 — lista después del cierre', () => {
  it('muestra recibido, entregado y por entregar, y el estado de cada cobro', () => {
    render(<CobrosPostCierreLista cobros={cobros} />)
    expect(sin(screen.getByTestId('cobros-post-cierre-efectivo').textContent)).toContain('40.000')
    expect(sin(screen.getByTestId('cobros-post-cierre-entregado').textContent)).toContain('12.000')
    expect(sin(screen.getByTestId('cobros-post-cierre-por-entregar').textContent)).toContain('28.000')
    expect(within(screen.getByTestId('cobro-post-cierre-p1')).getByText('Por entregar')).toBeTruthy()
    expect(within(screen.getByTestId('cobro-post-cierre-p3')).getByText(/^Entregado a Marta/)).toBeTruthy()
    expect(within(screen.getByTestId('cobro-post-cierre-p4')).getByText('Digital, no se entrega')).toBeTruthy()
  })

  it('sin bloque de acciones (no administrador) no hay botón para entregar', () => {
    render(<CobrosPostCierreLista cobros={cobros} />)
    expect(screen.queryByText(/Entregar al encargado/)).toBeNull()
  })
})

describe('#1222 fase 2 — entregar al encargado', () => {
  async function abrir(onEntregado = vi.fn()) {
    render(<PorEntregarPorPersona fecha="2026-03-24" cobros={cobros} onEntregado={onEntregado} />)
    fireEvent.click(screen.getByTestId('entregar-U:juan'))
    await screen.findByRole('option', { name: 'Marta' })
    return onEntregado
  }

  it('solo ofrece los cobros entregables de esa persona, todos marcados, con el total calculado', async () => {
    await abrir()
    const dialogo = screen.getByTestId('entrega-encargado-dialog')
    expect(within(dialogo).getAllByRole('checkbox')).toHaveLength(2)
    expect(sin(screen.getByTestId('entrega-total').textContent)).toContain('28.000')
    expect(within(dialogo).queryByRole('textbox')).toBeNull()
    expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(true)
  })

  it('desmarcar un cobro baja el total y avisa que sigue por entregar', async () => {
    await abrir()
    fireEvent.click(screen.getByTestId('entrega-cobro-a1'))
    expect(sin(screen.getByTestId('entrega-total').textContent)).toContain('20.000')
    expect(screen.getByText(/sigue «Por entregar» a nombre de Juan/).textContent).toContain("#798")
  })

  it('manda solo los ids marcados y el encargado; nunca un monto', async () => {
    const onEntregado = await abrir()
    fireEvent.click(screen.getByTestId('entrega-cobro-a1'))
    fireEvent.change(screen.getByLabelText('¿A quién se lo entregaste?'), { target: { value: 'u-marta' } })
    const boton = screen.getByTestId('entrega-confirmar')
    expect(sin(boton.textContent)).toMatch(/Sí, le entregué \$\s?20\.000 a Marta/)
    fireEvent.click(boton)
    await waitFor(() => expect(onEntregado).toHaveBeenCalledTimes(1))
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({
      fecha: '2026-03-24', encargadoId: 'u-marta', pagoIds: ['p1'], abonoIds: [], ingresoSaldoFavorIds: [],
    })
    expect(toastOk).toHaveBeenCalledWith(expect.stringContaining('a Marta'), expect.objectContaining({ description: expect.stringContaining('Juan tiene') }))
  })

  it('si otra pestaña ya lo entregó, muestra el mensaje del servidor y vuelve a leer el cierre', async () => {
    const onEntregado = await abrir()
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 409, json: async () => ({ success: false, error: { message: 'Ese cobro ya estaba marcado como entregado a Marta. No se registró otra entrega.' } }) }))
    fireEvent.change(screen.getByLabelText('¿A quién se lo entregaste?'), { target: { value: 'u-marta' } })
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    expect((await screen.findByRole('alert')).textContent).toBe('Ese cobro ya estaba marcado como entregado a Marta. No se registró otra entrega.')
    expect(onEntregado).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('entrega-encargado-dialog')).toBeTruthy()
  })

  it('un error del servidor no muestra detalles y dice que no se marcó nada', async () => {
    await abrir()
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 500, json: async () => ({ success: false, error: { message: 'stack interno' } }) }))
    fireEvent.change(screen.getByLabelText('¿A quién se lo entregaste?'), { target: { value: 'u-marta' } })
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo guardar la entrega. No se marcó nada; inténtalo de nuevo.')
  })
})

describe('#1222 fase 2 — aviso de día cerrado', () => {
  it('con cierre de hoy dice la hora en Bogotá', async () => {
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ cerrado: true, horaCierre: '2026-03-24T23:00:00.000Z' }) })) as unknown as typeof fetch
    const { AvisoDiaCerrado } = await import('../aviso-dia-cerrado')
    render(<AvisoDiaCerrado />)
    expect(sin((await screen.findByTestId('aviso-dia-cerrado')).textContent)).toMatch(/^Hoy ya se cerró a las 6:00 p.\s?m.: lo que registres ahora queda «Después del cierre»\.$/)
  })

  it('sin cierre o si la consulta falla no muestra nada', async () => {
    const { AvisoDiaCerrado } = await import('../aviso-dia-cerrado')
    for (const respuesta of [
      async () => ({ ok: true, json: async () => ({ cerrado: false, horaCierre: null }) }),
      async () => ({ ok: false, json: async () => ({}) }),
      async () => { throw new Error('sin red') },
    ]) {
      const f = vi.fn(respuesta)
      global.fetch = f as unknown as typeof fetch
      const { unmount } = render(<AvisoDiaCerrado />)
      await waitFor(() => expect(f).toHaveBeenCalled())
      await new Promise(r => setTimeout(r, 0))
      expect(screen.queryByTestId('aviso-dia-cerrado')).toBeNull()
      unmount()
    }
  })
})
