// @tests #1306 y observaciones de la QA del PR #1316 (#1029) — pantalla de Producción según el rol (maquetas aprobadas 23-dic):
// el sellador solo ve su historial (sin formulario, sin filtro de sellador, sin «Editar»); la asistente registra pero no
// corrige; un 403 no manda al inicio de sesión; cada ayudante muestra su rol en el turno; la diferencia del conteo es una etiqueta.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import ProduccionClient from '../index'
import type { ProduccionRegistro } from '../types'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('@/components/produccion/pending-sync-badge', () => ({ ProduccionPendingBadge: () => null }))
vi.mock('@/components/produccion/formulario-produccion', () => ({ FormularioProduccion: () => <div data-testid="formulario-produccion" /> }))
vi.mock('@/lib/dates', async (orig) => ({ ...(await orig<typeof import('@/lib/dates')>()), todayStringBogota: () => '2026-12-23' }))

const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', producido: number, fin: number | null, diferencia: number) => ({
  id: producto, producto, conteoA: producido, conteoB: producido, producido, stockIni: 0, ventas: 0, stockFinEsperado: producido,
  stockFinFisico: fin, diferencia, filtradas: 0, rotas: 0, consumoInterno: 0,
})
const part = (id: string, nombre: string, empaco: boolean, entubo: boolean) =>
  ({ trabajadorId: id, empaco, entubo, montoPacaAgua: 0, extraPacaAgua: 0, comision: 0, trabajador: { nombre } })
const REG_ABIERTO: ProduccionRegistro = {
  id: 'p23', fecha: '2026-12-23T15:00:00.000Z', turno: 'MANANA', trabajadorId: 's1', trabajador: { id: 's1', nombre: 'Kevin' }, obs: null,
  updatedAt: '2026-12-23T15:00:00.000Z', conteoFinalAlcance: 'TURNO', comSellTotal: 52800, tarifaComision: null,
  items: [item('PACA_AGUA', 120, 95, 0), item('PACA_HIELO', 40, 32, -2)], formaPago: 'SELLADOR',
  participantes: [part('a1', 'Ana', true, true)],
}
const REG_CERRADO: ProduccionRegistro = {
  ...REG_ABIERTO, id: 'p22', fecha: '2026-12-22T15:00:00.000Z', turno: 'JORNADA', conteoFinalAlcance: 'DIA',
  items: [item('PACA_AGUA', 200, 37, 3), item('PACA_HIELO', 0, null, 0)],
  participantes: [part('a1', 'Ana', true, false), part('l1', 'Luis', false, true)],
}

const fetchMock = vi.fn()
let estadoHistorial = 200
let bodegaPreview:import('@/lib/foto-bodega').VistaBodega|undefined
beforeEach(() => {
  estadoHistorial = 200
  bodegaPreview=undefined
  push.mockReset()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url)
    if (u.startsWith('/api/produccion/preview')) return { ok: true, status: 200, json: async () => ({ stockIniAgua: 0, stockIniHielo: 0, stockIniBotellon: 0, ventasAgua: 0, ventasHielo: 0, ventasBotellon: 0,bodega:bodegaPreview }) }
    if (u.startsWith('/api/produccion?')) return {
      ok: estadoHistorial < 400, status: estadoHistorial,
      json: async () => estadoHistorial < 400 ? { produccion: [REG_ABIERTO, REG_CERRADO], diasCerrados: ['2026-12-22'] } : { success: false, error: { message: 'No' } },
    }
    if (u.startsWith('/api/trabajadores')) return { ok: true, status: 200, json: async () => ({ trabajadores: [{ id: 's1', nombre: 'Kevin' }] }) }
    return { ok: true, status: 200, json: async () => ({}) }
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const pidio = (prefijo: string) => fetchMock.mock.calls.some(([u]) => String(u).startsWith(prefijo))

describe('#1306 · Producción según el rol', () => {
  it('sellador: solo su historial, en lectura, sin formulario, sin filtro de sellador y sin pedir el stock del día', async () => {
    render(<ProduccionClient rol="SELLADOR" />)
    expect(await screen.findByTestId('historial-fila-p23')).toBeInTheDocument()
    expect(screen.getByText('Tu producción registrada. Solo lectura.')).toBeInTheDocument()
    expect(screen.queryByTestId('seccion-registro')).toBeNull()
    expect(screen.queryByLabelText('Sellador')).toBeNull()
    expect(screen.queryByTestId('editar-p23')).toBeNull()
    expect(screen.getByTestId('historial-cerrado')).toHaveTextContent('Cierre confirmado: solo lectura')
    expect(screen.queryByRole('link', { name: 'En Cierre' })).toBeNull()
    expect(pidio('/api/produccion/preview')).toBe(false)
    expect(pidio('/api/trabajadores')).toBe(false)
    expect(push).not.toHaveBeenCalled()
  })

  it('asistente: registra, pero no ve «Editar» ni el enlace a Cierre', async () => {
    render(<ProduccionClient rol="ASISTENTE" />)
    expect(await screen.findByTestId('historial-fila-p23')).toBeInTheDocument()
    expect(await screen.findByTestId('formulario-produccion')).toBeInTheDocument()
    expect(screen.getByLabelText('Sellador')).toBeInTheDocument()
    expect(screen.queryByTestId('editar-p23')).toBeNull()
    expect(screen.queryByRole('link', { name: 'En Cierre' })).toBeNull()
  })

  it('admin: sigue con «Editar» y el enlace a Cierre', async () => {
    render(<ProduccionClient rol="ADMIN" />)
    expect(await screen.findByTestId('editar-p23')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'En Cierre' })).toBeInTheDocument()
  })

  it('H2: el admin no abre panel de cargas si solo hay producción atrasada; sí cuando existe causa de carga',async()=>{
    const normal={version:1 as const,corte:'2026-12-23T15:00:00.000Z',salidas:0,entradas:0,ajustes:0}
    bodegaPreview={esperadoPrevio:{agua:0,hielo:0,botellon:0},huella:{agua:'a',hielo:'h',botellon:'b'},
      movimientos:{agua:{...normal,incierta:true,produccionInciertaDesde:'2026-12-22'},hielo:normal,botellon:normal}}
    render(<ProduccionClient rol="ADMIN"/>)
    await screen.findByTestId('formulario-produccion')
    expect(screen.queryByTestId('conciliar-cargas-panel')).toBeNull()
    cleanup()
    bodegaPreview.movimientos.agua.cargaIncierta=true
    render(<ProduccionClient rol="ADMIN"/>)
    expect(await screen.findByTestId('conciliar-cargas-panel')).toBeInTheDocument()
  })

  it('cada ayudante dice qué hizo en el turno', async () => {
    render(<ProduccionClient rol="SELLADOR" />)
    expect(await screen.findByTestId('historial-fila-p23')).toHaveTextContent('con Ana (empacó y entubó)')
    expect(screen.getByTestId('historial-fila-p22')).toHaveTextContent('con Ana (empacó) y Luis (entubó)')
  })

  it('la diferencia del conteo final es una etiqueta: faltan en rojo, sobran en ámbar', async () => {
    render(<ProduccionClient rol="SELLADOR" />)
    await screen.findByTestId('historial-fila-p23')
    const faltan = screen.getByText('faltan 3')
    expect(faltan).toHaveAttribute('data-diferencia', 'faltan')
    expect(screen.getByTestId('historial-fila-p22')).toContainElement(faltan)
    const sobran = screen.getByText('sobran 2')
    expect(sobran).toHaveAttribute('data-diferencia', 'sobran')
    expect(screen.getByTestId('historial-fila-p23')).toContainElement(sobran)
  })

  it('sin permiso (403) avisa y no manda al inicio de sesión; sin sesión (401) sí', async () => {
    estadoHistorial = 403
    render(<ProduccionClient rol="REPARTIDOR" />)
    expect(await screen.findByText('Tu usuario no tiene acceso a Producción. Si lo necesitas, pídeselo al administrador.')).toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
    cleanup()
    estadoHistorial = 401
    render(<ProduccionClient rol="ADMIN" />)
    await waitFor(() => expect(push).toHaveBeenCalledWith('/login?callbackUrl=%2Fproduccion'))
  })
})
