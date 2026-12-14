// @tests #1243 — QA del PR #1244 en el formulario completo: con reparto a fiados anteriores, el «Resumen» y el botón no
// dicen «pagado/Cobrar» por dinero que fue a otro pedido, y al volver a la pestaña se pide de nuevo la vista previa.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { PedidosWorkspace } from '../index'

const ENTREGA_OK = {
  estado: 'SUFICIENTE', via: 'TEXTO', direccion: 'Cra 1', barrio: 'Centro', referencia: null,
  coords: null, linkUbicacion: null, linkResoluble: null, cobertura: 'no_evaluada',
  faltaBloqueante: [], faltaComplementario: [],
}
// El servidor calcula el pedido como si el pago fuera suyo (para promesa y límite) y aparte manda el reparto.
const calculation = { items: [{ producto: 'PACA_AGUA', cantidad: 1, precioUnitario: 30000, subtotal: 30000, precioOrigen: 'base' }], subtotal: 30000, recargoDomicilio: 0, total: 30000, totalPagado: 30000, saldoProyectado: 0, saldoFavorProyectado: 0, estadoEntregaProyectado: 'PENDIENTE', estadoPagoProyectado: 'PAGADO' }
const audit = { actor: 'u', accion: 'CREAR_PEDIDO', recurso: 'Pedido (nuevo)', valoresRelevantes: { total: 30000, clienteId: 'c1', canal: 'DOMICILIO', origen: 'PEDIDO', tienePrecioManual: false } }
const repartoFiados = {
  anteriores: [{ pedidoId: 'p1', numero: 1832, fecha: '2026-12-03T17:00:00.000Z', montoAplicado: 30000, saldoRestante: 0 }],
  alPedido: 0, saldoPedido: 30000, sobrante: 0, deudaAntes: 30000, deudaDespues: 30000, version: 'v1',
}
const base = { success: true, calculation, permissions: { canCreate: true, canSetManualPrice: true }, allowedActions: ['crear'],
  warnings: [], riskSignals: [], entrega: ENTREGA_OK, requiresAuthorization: false, auditPreview: audit }
const clientes = [{ id: 'c1', nombre: 'Tienda X', telefono: '3001112222', direccion: 'Cra 1', barrio: 'Centro' }]

describe('#1243 — formulario completo con reparto a fiados (QA del PR #1244)', () => {
  let previews: number
  let conReparto: boolean
  let grupoNombre: string | null
  beforeEach(() => {
    previews = 0
    conReparto = true
    grupoNombre = null
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.includes('/api/pedidos/preview')) {
        previews += 1
        const body = init?.body ? JSON.parse(init.body) : {}
        const pagado = (body.pagos ?? []).some((p: { monto: number }) => p.monto > 0)
        return { ok: true, json: async () => (pagado && conReparto ? { ...base, repartoFiados: { ...repartoFiados, ...(grupoNombre ? { grupoNombre } : {}) } } : pagado ? base
          : { ...base, calculation: { ...calculation, totalPagado: 0, saldoProyectado: 30000, estadoPagoProyectado: 'PENDIENTE' } }) }
      }
      if (url.includes('/fiado-status')) return { ok: true, json: async () => ({ success: true, status: { nivel: 'ok', count: 1, limite: 4 } }) }
      if (url.includes('/api/negocios')) return { ok: true, json: async () => ({ success: true, data: [] }) }
      if (url.includes('/api/precios/tabla')) return { ok: true, json: async () => ({ success: true, tabla: {} }) }
      if (url.includes('/api/productos/configs')) return { ok: true, json: async () => ({ success: true, productos: [] }) }
      if (/\/api\/clientes\/[^/]+$/.test(url)) return { ok: true, json: async () => ({ success: true, cliente: { id: 'c1', frecuenciaSugerida: null, productosSugeridos: [], pedidos: [] } }) }
      return { ok: true, json: async () => ({ success: true }) }
    }))
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  async function armar() {
    render(<PedidosWorkspace clientes={clientes} onSubmit={vi.fn().mockResolvedValue(true)} />)
    fireEvent.change(screen.getByTestId('cliente-search-input'), { target: { value: 'Tienda' } })
    fireEvent.click(await screen.findByTestId('cliente-search-result'))
    fireEvent.click(screen.getByTestId('workspace-inc-PACA_AGUA'))
    await waitFor(() => expect(screen.getByTestId('workspace-commit')).toBeEnabled(), { timeout: 3000 })
    fireEvent.click(screen.getByTestId('dinero-pagar-completo-EFECTIVO'))
  }

  it('con reparto: el Resumen no dice «Pagado», muestra el saldo del pedido nuevo y el botón no dice «Cobrar»', async () => {
    await armar()
    await waitFor(() => expect(screen.getByTestId('cobro-fiados-reparto')).toBeInTheDocument(), { timeout: 3000 })
    await waitFor(() => expect(screen.getByTestId('workspace-commit')).toBeEnabled(), { timeout: 3000 })
    const resumen = within(screen.getByTestId('workspace-calculo'))
    expect(resumen.queryByText('Pagado:')).toBeNull()
    expect(resumen.getByText('Saldo:')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-commit').textContent).not.toMatch(/Cobrar/)
    expect(screen.getByTestId('workspace-commit').textContent).toMatch(/Crear pedido/)
  })

  it('regresión: sin reparto (cliente sin fiados) el pago completo sigue siendo «Pagado» y «Cobrar»', async () => {
    conReparto = false
    await armar()
    await waitFor(() => expect(within(screen.getByTestId('workspace-calculo')).getByText('Pagado:')).toBeInTheDocument(), { timeout: 3000 })
    await waitFor(() => expect(screen.getByTestId('workspace-commit').textContent).toMatch(/Cobrar/), { timeout: 3000 })
    expect(screen.queryByTestId('cobro-fiados-reparto')).toBeNull()
  })

  it('#1039: con negocio, el resumen de deuda nombra al negocio, no al titular', async () => {
    grupoNombre = 'Granero El Sol'
    await armar()
    const panel = await screen.findByTestId('cobro-fiados-reparto', {}, { timeout: 3000 })
    expect(within(panel).getByText('Deuda de Granero El Sol antes')).toBeInTheDocument()
    expect(within(panel).queryByText('Deuda de Tienda X antes')).toBeNull()
  })

  it('al volver a la ventana con un reparto a la vista se pide otra vez la vista previa', async () => {
    await armar()
    await waitFor(() => expect(screen.getByTestId('cobro-fiados-reparto')).toBeInTheDocument(), { timeout: 3000 })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    const antes = previews
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(1000) })
    await waitFor(() => expect(previews).toBeGreaterThan(antes), { timeout: 3000 })
  })
})
