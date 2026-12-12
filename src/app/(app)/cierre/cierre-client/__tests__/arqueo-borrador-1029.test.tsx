// @tests #1029 HU-02: flujo real del conteo y aislamiento del borrador.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import CierreClient from '../index'
import { useArqueoBorrador } from '../use-arqueo-borrador'
import { llenarConteosReporte } from './llenar-conteos-reporte'

const contexto = vi.hoisted(() => ({ usuario: 'operador-a', base: 10000, cerrado: false }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: contexto.usuario, role: 'ADMIN' } } }) }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../use-base-caja-cierre', () => ({ useBaseCajaCierre: () => ({
  estado: 'ingresada', valor: contexto.base, actualizadaAt: null,
  refrescar: async () => ({ estado: 'ingresada', valor: contexto.base, actualizadaAt: null }),
}) }))

const FECHA_A = '2026-11-28'
const FECHA_B = '2026-11-27'
const clave = (usuario = contexto.usuario, fecha = FECHA_A) => `bambu:arqueo-borrador:v1:${usuario}:${fecha}`
const guardar = (usuario: string, fecha: string, cantidad: number, confirmado = true) => {
  sessionStorage.setItem(clave(usuario, fecha), JSON.stringify({ arqueo: { 10000: cantidad }, confirmado }))
}
const leer = (usuario: string, fecha: string) => JSON.parse(sessionStorage.getItem(clave(usuario, fecha)) ?? 'null') as unknown

beforeEach(() => {
  contexto.usuario = 'operador-a'; contexto.base = 10000; contexto.cerrado = false
  sessionStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, status: 200,
    json: async () => url === '/api/cierre/last' ? { cierre: null }
      : url === '/api/cierre/pendientes' ? { hoy: '2026-12-02', dias: [] }
      : { status: contexto.cerrado ? 'CERRADO' : 'COMPLETO', cierre: {
        fecha: new URL(url, 'http://localhost').searchParams.get('fecha'),
        numPedidos: 1, totalVentas: 10000, cobrado: 10000,
        cobroVentasHoy: 10000, cobroCartera: 0, cobroCarteraEfectivo: 0,
        cobroEfectivoHoy: 10000, cobroDigitalHoy: 0, fiado: 0, totalNotasCredito: 0,
        efectivo: 10000, transferencia: 0, nequi: 0, daviplata: 0, bono: 0,
        totalGastos: 0, ventasPorOrigen: [], facturasEmitidas: 0, facturas: [], embarques: [],
        descuentosRepartidorCount: 0, clientesNuevos: 0,
        comisionesAuto: { total: 0, repartidores: [] },
        // #1029 HU-03: sin producción reportada (y sin «no se produjo») el cierre se bloquea. Estas pruebas son del
        // arqueo: el día tiene una producción para que la fecha fija no dependa de la ventana de 30 días.
        producciones: [{ id: 'p1', turno: 'MANANA', trabajadorId: 't1', trabajador: 'Sellador', prodAgua: 0, prodHielo: 0, botellonesLlenados: 0 }],
      } },
  })))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); sessionStorage.clear() })

async function abrir() {
  await llenarConteosReporte()
  fireEvent.click(await screen.findByRole('button', { name: 'Contar Efectivo Físico' }))
  await screen.findByRole('button', { name: /Listo.*Terminar conteo/ })
}
const cerrarDia = () => screen.getByRole('button', { name: 'Cerrar Día' })
const cantidadDiezMil = () => {
  const controles = screen.getByRole('button', { name: 'Sumar 1 a $10.000' }).parentElement
  if (!controles) throw new Error('No se encontró la fila del billete de $10.000')
  return within(controles).getByRole('spinbutton')
}

describe('#1029 HU-02: arqueo real, no mock del componente de conteo', () => {
  it('un callback pendiente deja de autorizar el conteo cuando se abandona la pantalla', async () => {
    const vista = renderHook(() => useArqueoBorrador({
      usuarioId: 'operador-a', fecha: FECHA_A, efectivoEsperado: 20000, consulta: 'abierto',
    }))
    await waitFor(() => expect(vista.result.current.restaurado).toBe(true))
    act(() => { vista.result.current.confirmar() })
    const obtener = vista.result.current.obtenerConfirmado
    expect(obtener()?.totalContado).toBe(0)
    vista.unmount()
    expect(obtener()).toBeNull()
  })

  it('permite cero únicamente después de terminar el conteo explícitamente', async () => {
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    expect(cerrarDia()).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar conteo del efectivo' }))
    expect(cerrarDia()).toBeDisabled()
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    expect(screen.getByText(/Falta.*20\.000/, { selector: 'div.font-semibold' })).toBeInTheDocument()
  })

  it('editar un conteo confirmado y salir con X exige confirmarlo otra vez', async () => {
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar conteo del efectivo' }))
    expect(cerrarDia()).toBeDisabled()
  })

  it('recupera un borrador no confirmado tras desmontar y volver', async () => {
    const vista = render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar conteo del efectivo' }))
    await waitFor(() => expect(leer('operador-a', FECHA_A)).toEqual({ arqueo: { 10000: 1 }, confirmado: false }))
    vista.unmount()
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    expect(cantidadDiezMil()).toHaveValue(1)
    expect(cerrarDia()).toBeDisabled()
  })

  it('cambiar de fecha A a B y volver no borra ninguno de los dos conteos', async () => {
    guardar('operador-a', FECHA_A, 2)
    guardar('operador-a', FECHA_B, 3)
    render(<CierreClient initialFecha={FECHA_A} />)
    await screen.findByText('Tu conteo del efectivo')
    fireEvent.change(screen.getByLabelText('Fecha del cierre:'), { target: { value: FECHA_B } })
    await waitFor(() => expect(screen.getByLabelText('Fecha del cierre:')).toHaveValue(FECHA_B))
    await abrir()
    expect(cantidadDiezMil()).toHaveValue(3)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar conteo del efectivo' }))
    fireEvent.change(screen.getByLabelText('Fecha del cierre:'), { target: { value: FECHA_A } })
    await abrir()
    expect(cantidadDiezMil()).toHaveValue(2)
  })

  it('cambiar de operador no sobrescribe el borrador del nuevo operador', async () => {
    guardar('operador-a', FECHA_A, 2)
    guardar('operador-b', FECHA_A, 5)
    const vista = render(<CierreClient initialFecha={FECHA_A} />)
    await screen.findByText('Tu conteo del efectivo')
    contexto.usuario = 'operador-b'
    vista.rerender(<CierreClient initialFecha={FECHA_A} />)
    await act(async () => { await Promise.resolve() })
    await abrir()
    expect(cantidadDiezMil()).toHaveValue(5)
    expect(leer('operador-a', FECHA_A)).toEqual({ arqueo: { 10000: 2 }, confirmado: true })
  })

  it('restaurar un conteo confirmado compara contra el esperado actual, sin abrir el modal', async () => {
    guardar('operador-a', FECHA_A, 2)
    render(<CierreClient initialFecha={FECHA_A} />)
    const titulo = await screen.findByText('Tu conteo del efectivo')
    const tarjeta = titulo.parentElement?.parentElement
    expect(tarjeta).not.toBeNull()
    expect(within(tarjeta!).getByText('Cuadra — Todo coincide')).toBeInTheDocument()
    expect(within(tarjeta!).getByText('Debe haber').nextElementSibling).toHaveTextContent('20.000')
  })

  it('un borrador inválido no se transforma en cero confirmado', async () => {
    sessionStorage.setItem(clave(), JSON.stringify({ arqueo: { 10000: -1 }, confirmado: true }))
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    expect(cerrarDia()).toBeDisabled()
    expect(screen.queryByText('Tu conteo del efectivo')).not.toBeInTheDocument()
  })

  it('actualiza la comparación si cambia la base después de confirmar, sin alterar lo contado', async () => {
    const vista = render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    contexto.base = 15000
    vista.rerender(<CierreClient initialFecha={FECHA_A} />)
    expect(screen.getByText(/Falta.*5\.000/, { selector: 'div.font-semibold' })).toBeInTheDocument()
  })

  it('un cierre ya registrado en otra sesión invalida el borrador local', async () => {
    guardar('operador-a', FECHA_A, 2)
    contexto.cerrado = true
    render(<CierreClient initialFecha={FECHA_A} />)
    await screen.findByRole('heading', { name: 'Día cerrado' })
    await waitFor(() => expect(sessionStorage.getItem(clave())).toBeNull())
  })

  it('permite corregir y confirmar de nuevo un borrador dañado', async () => {
    sessionStorage.setItem(clave(), JSON.stringify({ arqueo: { 10000: -1 }, confirmado: true }))
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    expect(leer('operador-a', FECHA_A)).toEqual({ arqueo: { 10000: 1 }, confirmado: true })
  })

  it.each([
    { arqueo: { 10000: 1.5 }, confirmado: true },
    { arqueo: { 10000: 2, 25: 1 }, confirmado: true },
    { arqueo: [], confirmado: true },
    { confirmado: true },
    { arqueo: {}, confirmado: 'true' },
  ])('rechaza todo el borrador inválido: %j', async (guardado) => {
    sessionStorage.setItem(clave(), JSON.stringify(guardado))
    render(<CierreClient initialFecha={FECHA_A} />)
    await screen.findByRole('button', { name: 'Contar Efectivo Físico' })
    expect(cerrarDia()).toBeDisabled()
    expect(screen.queryByText('Tu conteo del efectivo')).not.toBeInTheDocument()
  })

  it('un fallo de almacenamiento avisa y conserva el conteo válido en memoria', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Sin espacio', 'QuotaExceededError') })
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    expect(await screen.findByText(/No se pudo conservar el borrador/)).toBeInTheDocument()
    expect(screen.getByText(/Falta.*10\.000/, { selector: 'div.font-semibold' })).toBeInTheDocument()
  })

  it.each([false, true])('no recrea el borrador tras cerrar (respuesta perdida: %s)', async (respuestaPerdida) => {
    const consultar = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, opciones) => {
      if (opciones?.method === 'POST') {
        contexto.cerrado = true
        if (respuestaPerdida) throw new TypeError('Respuesta perdida')
        return { ok: true, status: 201, json: async () => ({ cierre: { netoCaja: 20000 } }) } as Response
      }
      return consultar(input, opciones)
    })
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    fireEvent.click(cerrarDia())
    const dialogo = await screen.findByRole('dialog', { name: 'Confirmar cierre del día' })
    fireEvent.click(within(dialogo).getByRole('checkbox'))
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar cierre' }))
    // #1183: con 201 se muestra el Reporte Jefes; con la respuesta perdida, la consulta del día cerrado.
    await screen.findAllByText(/Día cerrado/)
    await waitFor(() => expect(sessionStorage.getItem(clave())).toBeNull())
    await act(async () => { await Promise.resolve() })
    expect(sessionStorage.getItem(clave())).toBeNull()
  })
})
