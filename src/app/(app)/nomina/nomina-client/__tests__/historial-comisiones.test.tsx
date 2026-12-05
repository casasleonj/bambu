// @tests #1010 F3 — interfaz de lectura, precisión, filtros y respuestas obsoletas.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HistorialComisiones } from '../historial-comisiones'
import { DetalleHistorial } from '../historial-detalle'
import { errorRango, guardarFiltro, importeComision, instanteComision, leerDetalle, leerLista, useLecturaComisiones, type DetalleComision, type ListaComisiones } from '../historial-datos'
import type { PagoHistorialComision } from '@/lib/nomina-historial-comisiones-calculo'
import { resumirPagosComision } from '@/lib/nomina-historial-comisiones-calculo'
import { construirEvidenciaComision } from '@/lib/comision-evidencia'
import NominaPage from '../index'

const sesion = vi.hoisted(() => ({ role: 'ADMIN', id: 'admin-sintetico' }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: sesion.id, role: sesion.role } }, status: 'authenticated' }) }))

const request = vi.fn<typeof fetch>()
const dia = '2026-11-30'
const pago = (id: string, monto: number, metodo = 'EFECTIVO'): PagoHistorialComision => ({ id, monto, metodo,
  trabajadorId: 't1', nombre: 'Trabajador sintético', concepto: 'REPARTO', fechaTrabajo: dia,
  fechaPagoReal: '2026-12-01', registradoAt: '2026-12-02T13:15:00.000Z', registradoPor: 'Admin sintético', correccion: null })
const pagos = [pago('p1', 20000), pago('p2', 35000, 'NEQUI')]
function lista(): ListaComisiones {
  return { filtro: { desde: dia, hasta: dia, porFecha: 'TRABAJO', pagina: 1, tamano: 20 },
    resumen: resumirPagosComision(pagos), totalJornadas: 1, totalPaginas: 1,
    jornadas: [{ trabajadorId: 't1', nombre: 'Trabajador sintético', concepto: 'REPARTO', fechaTrabajo: dia,
      pagos: [...pagos], subtotalFiltro: resumirPagosComision(pagos), totalJornada: resumirPagosComision(pagos) }] }
}
function detalle(): DetalleComision {
  return { trabajadorId: 't1', fechaTrabajo: dia, concepto: 'REPARTO', pagos: [...pagos],
    totalJornada: resumirPagosComision(pagos), evidenciaAlPagar: 'NO_VERIFICADA',
    evidenciasAlRegistrar: pagos.map(p => ({ pagoId: p.id, estado: 'NO_VERIFICADA', evidencia: null })),
    referencias: [], correcciones: [], trabajo: null }
}
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  sesion.role = 'ADMIN'
  window.history.replaceState(null, '', '/nomina?vista=comisiones&comisionesDesde=2026-11-30&comisionesHasta=2026-11-30')
  vi.stubGlobal('fetch', request)
  request.mockImplementation(async input => String(input).startsWith('/api/trabajadores')
    ? response({ trabajadores: [{ id: 't1', nombre: 'Trabajador sintético', activo: false }] })
    : String(input).includes('modo=detalle') ? response({ detalle: detalle() }) : response(lista()))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); request.mockReset() })

describe('#1010 F3 historial de lectura', () => {
  it('conserva creación de liquidaciones y separa filtros de la vista de comisiones', async () => {
    window.history.replaceState(null, '', '/nomina')
    const navegar = vi.spyOn(window.history, 'replaceState')
    render(<NominaPage />)
    fireEvent.click(screen.getByRole('button', { name: /Nueva Nómina/ }))
    expect(screen.getByLabelText(/Fecha Inicio/)).toBeVisible()
    expect(screen.getByRole('button', { name: /Calcular Automático/ })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Comisiones pagadas' }))
    await screen.findByText('Trabajador sintético')
    expect(screen.queryByRole('button', { name: /Nueva Nómina/ })).not.toBeInTheDocument()
    expect(request.mock.calls.some(([u]) => String(u) === '/api/trabajadores?activo=all')).toBe(true)
    expect(typeof navegar.mock.calls.at(-1)?.[2]).toBe('string')
    guardarFiltro({ desde: dia, hasta: dia, porFecha: 'PAGO' }, 1)
    expect(typeof navegar.mock.calls.at(-1)?.[2]).toBe('string')
  })

  it('un cambio de sesión sin permiso retira el historial anterior', async () => {
    const vista = render(<NominaPage />)
    await screen.findByText('Trabajador sintético')
    sesion.role = 'ASISTENTE'
    vista.rerender(<NominaPage />)
    expect(screen.getByRole('alert')).toHaveTextContent('No tienes permiso')
    expect(screen.queryByTestId('pago-comision')).not.toBeInTheDocument()
  })

  it('lista cada pago una vez, incluye inactivos y no carga el detalle automáticamente ni escribe', async () => {
    render(<HistorialComisiones />)
    await screen.findByText('Trabajador sintético')
    expect(screen.getAllByTestId('pago-comision')).toHaveLength(2)
    expect(screen.getByText('Desactivado')).toBeVisible()
    expect(request.mock.calls.some(([u]) => String(u).includes('modo=detalle'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Ver trabajo y trazabilidad/ }))
    await screen.findByText('Evidencia al registrar: No verificable.')
    expect(request.mock.calls.filter(([u]) => String(u).includes('modo=detalle'))).toHaveLength(1)
    expect(request.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  })

  it('dos desembolsos no duplican unidades; una sola evidencia seleccionada, fuentes actuales separadas', async () => {
    const d = detalle()
    const e = construirEvidenciaComision({ trabajadorId: 't1', fechaTrabajo: dia,
      fechaPagoRealDeclarada: '2026-12-01', registradoAt: pagos[1].registradoAt,
      totalCentavos: 5500000, pagadoAntesCentavos: 2000000, desembolsoCentavos: 3500000 }, {
      tipo: 'REPARTO', tarifasCentavos: { agua: 25000, hielo: 50000, botellon: 0 },
      unidades: { agua: 200, hielo: 10, botellon: 0 }, importesCentavos: { agua: 5000000, hielo: 500000, botellon: 0 },
      fuentes: [{ id: 'pedido-ausente', origen: 'SIN_EMBARQUE', unidades: { agua: 200, hielo: 10, botellon: 0 } }],
    })
    d.evidenciasAlRegistrar[1] = { pagoId: 'p2', estado: 'REGISTRADA', evidencia: e }
    d.referencias = [{ tipo: 'PEDIDO', id: 'pedido-ausente', numero: null, disponible: false, href: null }]
    request.mockResolvedValue(response({ detalle: d }))
    render(<DetalleHistorial jornada={lista().jornadas[0]} actualizar={vi.fn()} />)
    const tabla = await screen.findByRole('table')
    expect(within(tabla).getAllByText('200')).toHaveLength(1)
    expect(within(tabla).getAllByText('10')).toHaveLength(1)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText(/Fuente actual no disponible/)).toBeVisible()
    fireEvent.change(screen.getByLabelText('Registro a consultar'), { target: { value: 'p1' } })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByText('Evidencia al registrar: No verificable.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cálculo actual' }))
    expect(screen.getByText('Cálculo actual: No verificable.')).toBeVisible()
  })

  it('distingue subtotal filtrado del total de jornada y pagos fuera del rango', async () => {
    const l = lista(); l.jornadas[0].pagos = [pagos[0]]; l.jornadas[0].subtotalFiltro = resumirPagosComision([pagos[0]])
    l.resumen = resumirPagosComision([pagos[0]])
    request.mockImplementation(async input => String(input).startsWith('/api/trabajadores') ? response({ trabajadores: [] })
      : String(input).includes('modo=detalle') ? response({ detalle: detalle() }) : response(l))
    render(<HistorialComisiones />)
    await screen.findByText('Subtotal del filtro')
    expect(screen.getByText(/Total pagado de la jornada:/)).toHaveTextContent('55.000')
    expect(screen.getByTestId('total-comisiones-filtro')).toHaveTextContent('20.000')
    fireEvent.click(screen.getByRole('button', { name: /Ver trabajo y trazabilidad/ }))
    expect(await screen.findByText('Ver 1 pago(s) fuera del rango')).toBeVisible()
  })

  it('fecha no verificada permanece explícita y conserva centavos', async () => {
    const l = lista(); const p = { ...pagos[0], monto: 1234.56, fechaPagoReal: null }
    l.jornadas[0].pagos = [p]; l.resumen = resumirPagosComision([p]); l.jornadas[0].subtotalFiltro = l.resumen; l.jornadas[0].totalJornada = l.resumen
    request.mockResolvedValue(response(l))
    render(<HistorialComisiones />)
    await screen.findByText('No verificable')
    expect(screen.getByTestId('total-comisiones-filtro')).toHaveTextContent('1.234,56')
    expect(screen.getByText(/Su registro no confirma/)).toBeVisible()
    expect(screen.getByText(/Solo consta el registro/)).toBeVisible()
  })

  it('rango excesivo no consulta ni muestra totales de otro rango', async () => {
    window.history.replaceState(null, '', '/nomina?comisionesDesde=2026-01-01&comisionesHasta=2026-12-05')
    render(<HistorialComisiones />)
    expect(screen.getByRole('alert')).toHaveTextContent('hasta 93 días')
    expect(request.mock.calls.filter(([u]) => String(u).startsWith('/api/nomina/'))).toHaveLength(0)
    expect(screen.queryByTestId('total-comisiones-filtro')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Trabajador')).toContainHTML('Trabajador sintético'))
  })

  it('aplicar un rango inválido después de uno válido retira también el total anterior', async () => {
    render(<HistorialComisiones />)
    await screen.findByTestId('total-comisiones-filtro')
    const antes = request.mock.calls.filter(([u]) => String(u).startsWith('/api/nomina/')).length
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-01-01' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-05' } })
    fireEvent.click(screen.getByRole('button', { name: 'Consultar' }))
    expect(screen.getByRole('alert')).toHaveTextContent('hasta 93 días')
    expect(screen.queryByTestId('total-comisiones-filtro')).not.toBeInTheDocument()
    expect(request.mock.calls.filter(([u]) => String(u).startsWith('/api/nomina/'))).toHaveLength(antes)
    expect(screen.getByTestId('filtro-comisiones-aplicado')).toHaveTextContent('Rango sin consultar')
  })

  it('un detalle corregido después de la lista exige actualizar sin mezclar fechas/totales', async () => {
    const d = detalle(); d.pagos[0] = { ...d.pagos[0], fechaPagoReal: '2026-12-02' }
    request.mockResolvedValue(response({ detalle: d }))
    const actualizar = vi.fn()
    render(<DetalleHistorial jornada={lista().jornadas[0]} actualizar={actualizar} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Actualizar historial' }))
    expect(actualizar).toHaveBeenCalledOnce()
    expect(screen.queryByText('Evidencia al registrar')).not.toBeInTheDocument()
  })

  it('un fallo del detalle conserva los pagos y permite reintento', async () => {
    request.mockImplementation(async input => String(input).startsWith('/api/trabajadores') ? response({ trabajadores: [] })
      : String(input).includes('modo=detalle') ? response({ error: { message: 'Fallo sintético' } }, 500) : response(lista()))
    render(<HistorialComisiones />)
    await screen.findByText('Trabajador sintético')
    fireEvent.click(screen.getByRole('button', { name: /Ver trabajo y trazabilidad/ }))
    expect(await screen.findByRole('button', { name: 'Reintentar detalle' })).toBeVisible()
    expect(screen.getAllByTestId('pago-comision')).toHaveLength(2)
  })
})

describe('#1010 F3 respuestas fuera de orden', () => {
  it('cancela y descarta una respuesta anterior incluso si el transporte ignora AbortSignal', async () => {
    const pendientes: Array<(r: Response) => void> = []
    request.mockImplementation(() => new Promise(resolve => pendientes.push(resolve)))
    const interpretar = (v: unknown) => String(v)
    const { result, rerender } = renderHook(({ url }) => useLecturaComisiones(url, interpretar), { initialProps: { url: '/a' } })
    rerender({ url: '/b' })
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => pendientes[1](response('nuevo')))
    expect(result.current).toMatchObject({ estado: 'datos', datos: 'nuevo' })
    await act(async () => pendientes[0](response('antiguo')))
    expect(result.current).toMatchObject({ estado: 'datos', datos: 'nuevo' })
    rerender({ url: '/c' })
    expect(result.current.estado).toBe('carga')
    await act(async () => pendientes[2](response({ error: { message: 'Sin permiso' } }, 403)))
    await waitFor(() => expect(result.current).toMatchObject({ estado: 'error', mensaje: 'Sin permiso' }))
  })

  it('rechaza contratos incompletos en lugar de rellenarlos con ceros y valida fechas', () => {
    expect(() => leerLista({ jornadas: [] })).toThrow()
    expect(() => leerDetalle({ detalle: {} })).toThrow()
    expect(importeComision(null)).toBe('No verificable')
    expect(importeComision(0)).not.toBe('No verificable')
    expect(importeComision(1234.56)).toContain('1.234,56')
    expect(instanteComision('2026-12-02T04:59:00.000Z')).toContain('01/12/2026')
    expect(errorRango({ desde: '2026-02-30', hasta: '2026-03-01', porFecha: 'TRABAJO' })).not.toBeNull()
    expect(errorRango({ desde: '2026-01-01', hasta: '2026-04-03', porFecha: 'PAGO' })).toBeNull()
    expect(errorRango({ desde: '2026-01-01', hasta: '2026-04-04', porFecha: 'PAGO' })).not.toBeNull()
  })
})
