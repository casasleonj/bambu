// @tests #1029 HU-03 — conteo final del cierre con la consulta de producción.
// Fija lo que viaja en el POST /api/cierre (stockFin*), que es el inicial del día siguiente y el stock del Dashboard:
// una consulta nunca viaja. Regla del PO (11-dic): sin producción reportada ni «ese día no se produjo» no se cierra
// (solo en días donde se puede reportar producción; fuera de esa ventana se conserva el comportamiento anterior).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CierreClient from '../index'
import { llenarConteosReporte } from './llenar-conteos-reporte'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { role: 'ADMIN' } } }) }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/components/arqueo-caja', () => ({
  DENOMINACIONES: [],
  default: ({ efectivoEsperado, onChange, onConfirm, onOpen }: { efectivoEsperado: number; onChange: (value: unknown) => void; onConfirm?: () => void; onOpen?: () => void }) => <>
    <button onClick={() => { onOpen?.(); onChange({ arqueo: { 10000: 1 }, totalContado: 10000, diferencia: 10000 - efectivoEsperado }); onConfirm?.() }}>Conteo de prueba</button>
  </>,
}))

const FECHA = '2026-03-14'
const cierreBase = {
  huellaEfectivo: 'a'.repeat(64), baseArqueo: { valor: 10000, actualizadaAt: '2026-03-14T12:00:00.000Z' },
  fecha: FECHA, numPedidos: 1, totalVentas: 90000, cobrado: 90000,
  cobroVentasHoy: 5000, cobroCartera: 0, cobroCarteraEfectivo: 0, cobroEfectivoHoy: 5000, cobroDigitalHoy: 0,
  fiado: 0, totalNotasCredito: 0,
  efectivo: 5000, transferencia: 0, nequi: 0, daviplata: 0, bono: 0, totalGastos: 0,
  ventasPorOrigen: [], facturasEmitidas: 0, facturas: [], embarques: [],
  descuentosRepartidorCount: 0, clientesNuevos: 0,
  comisionesAuto: { total: 0, repartidores: [] },
  aguaVendida: 330, hieloVendido: 0, botellonVendido: 0,
}
// Ejemplo de la maqueta aprobada: inicial 50 + producido 400 − vendido 330 − pérdidas 10 = 110.
const conProduccion = {
  ...cierreBase,
  produccion: {
    prodAgua: 400, prodHielo: 0, stockIniAgua: 50, stockIniHielo: 0, stockFinAgua: 110, stockFinHielo: 0,
    stockIniBotellon: 0, botellonesLlenados: 0, stockFinBotellon: 0,
    filtradasAgua: 10, rotasAgua: 0, consumoInternoAgua: 0, filtradasHielo: 0, rotasHielo: 0, consumoInternoHielo: 0,
  },
  producciones: [{ id: 'p1', turno: 'MANANA', trabajadorId: 't1', trabajador: 'Sellador', prodAgua: 400, prodHielo: 0, botellonesLlenados: 0 }],
}
const sinProduccionReportada = {
  ...cierreBase,
  aguaVendida: 330,
  produccion: null,
  producciones: [],
  stockInicialSugerido: { stockIniAgua: 50, stockIniHielo: 0, stockIniBotellon: 0 },
}

const fetchMock = vi.fn()
const montarCon = (cierre: unknown) => {
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST' && url === '/api/cierre') return { ok: true, status: 201, json: async () => ({ cierre: { netoCaja: 15000 } }) }
    if (String(url).startsWith('/api/trabajadores')) return { ok: true, status: 200, json: async () => ({ trabajadores: [] }) }
    return {
      ok: true, status: 200,
      json: async () => String(url).startsWith('/api/config') ? { config: { valor: '10000', updatedAt: '2026-03-14T12:00:00.000Z' } }
        : url === '/api/cierre/last' ? { cierre: null }
        : url === '/api/cierre/pendientes' ? { hoy: FECHA, dias: [] }
        : { cierre, status: 'COMPLETO', embarquesPendientes: [] },
    }
  })
}
beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

const bloqueAgua = () => screen.getByRole('heading', { name: 'Agua', level: 4 }).closest('div.rounded-lg') as HTMLElement
const postCierre = () => fetchMock.mock.calls.filter(([u, o]) => u === '/api/cierre' && (o as RequestInit | undefined)?.method === 'POST')
async function cerrarDia() {
  await llenarConteosReporte()
  fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar Día' }))
  const dialog = await screen.findByRole('dialog', { name: 'Confirmar cierre del día' })
  fireEvent.click(within(dialog).getByRole('checkbox'))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar cierre' }))
  await waitFor(() => expect(postCierre()).toHaveLength(1))
  return JSON.parse(String((postCierre()[0][1] as RequestInit).body)) as Record<string, unknown>
}

describe('#1029 caracterización: conteo final con producción reportada', () => {
  it('muestra el conteo oficial de la producción en el campo y la fórmula 50 + 400 − 330 − 10 = 110', async () => {
    montarCon(conProduccion)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    const bloque = bloqueAgua()
    expect(within(bloque).getByText('Cuadrado')).toBeInTheDocument()
    expect(within(bloque).getByRole('spinbutton')).toHaveValue(110)
  })

  it('una consulta (140) no viaja: al cerrar se envía el oficial 110 y lo producido reportado 400', async () => {
    montarCon(conProduccion)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    fireEvent.change(within(bloqueAgua()).getByRole('spinbutton'), { target: { value: '140' } })
    expect(within(bloqueAgua()).getByText('Consulta')).toBeInTheDocument()
    const body = await cerrarDia()
    expect(body.stockFinAgua).toBe(110)
    expect(body.prodAgua).toBe(400)
    expect(body.sinProduccion).toBe(false)
    // Ninguna producción se crea desde la consulta
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/produccion'))).toBe(false)
  })

  it('al cerrar envía stockFinAgua = 110 (el oficial) y el inicial vigente', async () => {
    montarCon(conProduccion)
    render(<CierreClient initialFecha={FECHA} />)
    const body = await cerrarDia()
    expect(body.stockFinAgua).toBe(110)
    expect(body.prodAgua).toBe(400)
    expect(body.stockIniAgua).toBe(50)
  })
})

describe('#1029 caracterización: sin producción reportada', () => {
  it('avisa «Falta producción», muestra «—» en Producido y Debería haber y deja escribir el conteo', async () => {
    montarCon(sinProduccionReportada)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    const bloque = bloqueAgua()
    expect(within(bloque).getByTestId('stock-falta-produccion')).toBeInTheDocument()
    expect(within(bloque).getAllByText('—').length).toBeGreaterThanOrEqual(2)
    expect(within(bloque).getByRole('spinbutton')).toBeInTheDocument()
    expect(within(bloque).queryByText(/Diferencia/)).toBeNull()
  })

  it('en un día reciente sin producción ni casilla no se puede cerrar y el conteo es solo consulta', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${FECHA}T15:00:00-05:00`))
    montarCon(sinProduccionReportada)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    fireEvent.change(within(bloqueAgua()).getByRole('spinbutton'), { target: { value: '140' } })
    expect(within(bloqueAgua()).getByText('Consulta')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
    expect(screen.getByTestId('cierre-falta-produccion')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar Día' })).toBeDisabled()
    // Al marcar «Ese día no se produjo» el campo vuelve a ser el conteo oficial y el cierre se habilita.
    fireEvent.click(screen.getByTestId('sin-produccion'))
    expect(screen.queryByTestId('cierre-falta-produccion')).toBeNull()
    expect(within(bloqueAgua()).queryByText('Consulta')).toBeNull()
  })

  it('un día fuera de la ventana de 30 días conserva el comportamiento anterior: se cierra y el número viaja como stockFinAgua', async () => {
    montarCon(sinProduccionReportada)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    fireEvent.change(within(bloqueAgua()).getByRole('spinbutton'), { target: { value: '140' } })
    const body = await cerrarDia()
    expect(body.stockFinAgua).toBe(140)
    expect(JSON.parse(String(body.reporte)).sinProduccion).toBe(false)
  })

  it('con «ese día no se produjo» el número escrito es el conteo oficial y viaja como stockFinAgua', async () => {
    // La casilla solo se ofrece en días recientes (DIAS_MAX_PRODUCCION_ATRASADA): se fija «hoy» en la fecha del cierre.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${FECHA}T15:00:00-05:00`))
    montarCon(sinProduccionReportada)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    fireEvent.click(await screen.findByTestId('sin-produccion'))
    fireEvent.change(within(bloqueAgua()).getByRole('spinbutton'), { target: { value: '120' } })
    expect(within(bloqueAgua()).queryByTestId('stock-falta-produccion')).toBeNull()
    const body = await cerrarDia()
    expect(body.stockFinAgua).toBe(120)
    expect(JSON.parse(String(body.reporte)).sinProduccion).toBe(true)
  })
})

// #1207 (decisión del PO 2026-12-12): con producción pero sin conteo final no se cierra; se completa en Producción.
describe('#1207: producción sin conteo final', () => {
  const sinConteoFinal = {
    ...conProduccion,
    produccion: { ...conProduccion.produccion, stockFinAgua: null, stockFinHielo: 0 },
  }

  it('en un día reciente avisa «Falta el conteo final», enlaza a Producción con la fecha y no deja cerrar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${FECHA}T15:00:00-05:00`))
    montarCon(sinConteoFinal)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    const bloque = bloqueAgua()
    expect(within(bloque).getByTestId('stock-falta-conteo-final')).toBeInTheDocument()
    // Nunca 0 en lugar del conteo que falta.
    expect(within(bloque).getByRole('spinbutton')).toHaveValue(null)
    expect(within(bloque).getByRole('link', { name: 'Agregar el conteo final en Producción' })).toHaveAttribute('href', `/produccion?fecha=${FECHA}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
    expect(screen.getByTestId('cierre-falta-conteo-final')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar Día' })).toBeDisabled()
    expect(postCierre()).toHaveLength(0)
  })

  it('el Inventario ya no lista producciones ni ofrece «Ver y corregir» o «+ Agregar otra producción»', async () => {
    montarCon(conProduccion)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    expect(screen.queryByTestId('producciones-del-dia')).toBeNull()
    expect(screen.queryByText('Ver y corregir')).toBeNull()
    expect(screen.queryByTestId('agregar-produccion')).toBeNull()
    expect(screen.queryByTestId('form-produccion-cierre')).toBeNull()
  })

  it('con el conteo final completo se cierra como antes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${FECHA}T15:00:00-05:00`))
    montarCon(conProduccion)
    render(<CierreClient initialFecha={FECHA} />)
    const body = await cerrarDia()
    expect(body.stockFinAgua).toBe(110)
    expect(screen.queryByTestId('cierre-falta-conteo-final')).toBeNull()
  })
})
