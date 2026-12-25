// @tests #1029 HU-02: flujo real del conteo y aislamiento del borrador.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import CierreClient from '../index'
import { useArqueoBorrador } from '../use-arqueo-borrador'
import { llenarConteosReporte } from './llenar-conteos-reporte'

const contexto = vi.hoisted(() => ({ usuario: 'operador-a', base: 10000, cerrado: false, huella: 'a'.repeat(64) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: contexto.usuario, role: 'ADMIN' } } }) }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../use-base-caja-cierre', () => ({ useBaseCajaCierre: () => ({
  estado: 'ingresada', valor: contexto.base, actualizadaAt: '2026-11-28T14:00:00.000Z',
  refrescar: async () => ({ estado: 'ingresada', valor: contexto.base, actualizadaAt: '2026-11-28T14:00:00.000Z' }),
}) }))

const FECHA_A = '2026-11-28'
const FECHA_B = '2026-11-27'
const clave = (usuario = contexto.usuario, fecha = FECHA_A) => `bambu:arqueo-borrador:v1:${usuario}:${fecha}`
const guardar = (usuario: string, fecha: string, cantidad: number, confirmado = true) => {
  sessionStorage.setItem(clave(usuario, fecha), JSON.stringify({ arqueo: { 10000: cantidad }, confirmado,
    ...(confirmado ? { confirmacion: { huella: contexto.huella, esperado: 20000, totalContado: cantidad * 10000, at: '2026-11-28T15:00:00.000Z' } } : {}) }))
}
const leer = (usuario: string, fecha: string) => JSON.parse(sessionStorage.getItem(clave(usuario, fecha)) ?? 'null') as unknown

beforeEach(() => {
  contexto.usuario = 'operador-a'; contexto.base = 10000; contexto.cerrado = false; contexto.huella = 'a'.repeat(64)
  sessionStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, status: 200,
    json: async () => url === '/api/cierre/last' ? { cierre: null }
      : url === '/api/cierre/pendientes' ? { hoy: '2026-12-02', dias: [] }
      : { status: contexto.cerrado ? 'CERRADO' : 'COMPLETO', cierre: {
        fecha: new URL(url, 'http://localhost').searchParams.get('fecha'),
        huellaEfectivo: contexto.huella, baseArqueo: { valor: contexto.base, actualizadaAt: '2026-11-28T14:00:00.000Z' },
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
  fireEvent.click(await screen.findByRole('button', { name: 'Contar el efectivo' }))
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
      usuarioId: 'operador-a', fecha: FECHA_A, efectivoEsperado: 20000, huella: contexto.huella, consulta: 'abierto',
    }))
    await waitFor(() => expect(vista.result.current.restaurado).toBe(true))
    act(() => { vista.result.current.iniciarRevision(); vista.result.current.confirmar() })
    const obtener = vista.result.current.obtenerConfirmado
    expect(obtener()?.totalContado).toBe(0)
    vista.unmount()
    expect(obtener()).toBeNull()
  })

  it('reconexión retiene el bloqueo hasta la lectura exitosa; un formulario abierto no confirma la huella previa', async () => {
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    await abrir()
    const fetchOriginal = vi.mocked(fetch).getMockImplementation()!
    let liberar!: () => void
    const espera = new Promise<void>(resolve => { liberar = resolve })
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith('/api/cierre?fecha=')) await espera
      return fetchOriginal(url, init)
    })
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeEnabled()
    contexto.huella = 'b'.repeat(64)
    online.mockReturnValue(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    // La lectura nueva se encuentra deliberadamente pendiente; el valor anterior
    // NO autoriza ni el cierre ni el botón de confirmación.
    expect(screen.getByRole('button', { name: 'Verificando efectivo…' })).toBeDisabled()
    expect(cerrarDia()).toBeDisabled()
    expect(screen.queryByRole('button', { name: /Listo.*Terminar conteo/ })).not.toBeInTheDocument()
    await act(async () => { liberar(); await espera })
    await screen.findByRole('button', { name: /Listo.*Terminar conteo/ })
    expect(cerrarDia()).toBeDisabled()
    expect(screen.getByText('Revisa el conteo después del movimiento')).toBeInTheDocument()
    online.mockRestore()
  }, 15000)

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
    expect(leer('operador-a', FECHA_A)).toMatchObject({ arqueo: { 10000: 2 }, confirmado: true })
  })

  it('restaurar un conteo confirmado con huella vigente, sin abrir el modal', async () => {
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

  it('si cambia la base no fabrica un faltante ni altera lo contado', async () => {
    const vista = render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    contexto.base = 15000
    vista.rerender(<CierreClient initialFecha={FECHA_A} />)
    expect(cerrarDia()).toBeDisabled()
    expect(screen.getByText('Diferencia pendiente de confirmar')).toBeInTheDocument()
    expect(screen.queryByText(/Falta.*5\.000/, { selector: 'div.font-semibold' })).not.toBeInTheDocument()
  })

  it('un conteo confirmado antiguo sin huella conserva cantidades pero no autoriza cierre', async () => {
    sessionStorage.setItem(clave(), JSON.stringify({ arqueo: { 10000: 2 }, confirmado: true }))
    render(<CierreClient initialFecha={FECHA_A} />)
    await screen.findByRole('button', { name: 'Revisar conteo' })
    expect(cerrarDia()).toBeDisabled()
    expect(screen.queryByText('Cuadra — Todo coincide')).not.toBeInTheDocument()
  })

  it('cambiar hechos con igual saldo invalida la confirmación; confirmar igual requiere revisión explícita', async () => {
    const vista = renderHook(({ huella }) => useArqueoBorrador({
      usuarioId: 'operador-a', fecha: FECHA_A, efectivoEsperado: 20000, huella, consulta: 'abierto',
    }), { initialProps: { huella: 'a'.repeat(64) } })
    await waitFor(() => expect(vista.result.current.restaurado).toBe(true))
    act(() => { vista.result.current.actualizar({10000: 2}); vista.result.current.iniciarRevision(); vista.result.current.confirmar() })
    expect(vista.result.current.confirmado).toBe(true)
    vista.rerender({ huella: 'b'.repeat(64) })
    expect(vista.result.current.confirmado).toBe(false)
    expect(vista.result.current.obtenerConfirmado()).toBeNull()
    expect(vista.result.current.totalContado).toBe(20000)
    act(() => { vista.result.current.iniciarRevision(); expect(vista.result.current.confirmar()).toBeNull() })
    act(() => { expect(vista.result.current.confirmar(true)?.totalContado).toBe(20000) })
    expect(vista.result.current.confirmado).toBe(true)
    vista.rerender({ huella: 'c'.repeat(64) })
    expect(vista.result.current.obtenerConfirmado()).toBeNull()
  })

  it('la huella cambia durante revisión y no autoriza el callback anterior', async () => {
    const vista = renderHook(({ huella }) => useArqueoBorrador({
      usuarioId: 'operador-a', fecha: FECHA_A, efectivoEsperado: 20000, huella, consulta: 'abierto',
    }), { initialProps: { huella: 'a'.repeat(64) } })
    await waitFor(() => expect(vista.result.current.restaurado).toBe(true))
    act(() => { vista.result.current.iniciarRevision(); vista.result.current.actualizar({10000: 1}) })
    const confirmarAnterior = vista.result.current.confirmar
    vista.rerender({ huella: 'c'.repeat(64) })
    act(() => { expect(confirmarAnterior()).toBeNull() })
    expect(vista.result.current.confirmado).toBe(false)
    expect(vista.result.current.totalContado).toBe(10000)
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
    expect(leer('operador-a', FECHA_A)).toMatchObject({ arqueo: { 10000: 1 }, confirmado: true, confirmacion: { huella: contexto.huella, esperado: 20000, totalContado: 10000 } })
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
    await screen.findByRole('button', { name: 'Contar el efectivo' })
    expect(cerrarDia()).toBeDisabled()
    expect(screen.queryByText('Tu conteo del efectivo')).not.toBeInTheDocument()
  })

  it('un fallo de almacenamiento avisa y conserva el conteo válido en memoria', async () => {
    // Inyectar el fallo en el almacén que usa el hook, no en un prototipo
    // que puede pertenecer a otra ventana en jsdom.
    const fallo = vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new DOMException('Sin espacio', 'QuotaExceededError') })
    render(<CierreClient initialFecha={FECHA_A} />)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Sumar 1 a $10.000' }))
    fireEvent.click(screen.getByRole('button', { name: /Listo.*Terminar conteo/ }))
    await waitFor(() => expect(cerrarDia()).toBeEnabled())
    expect(fallo).toHaveBeenCalled()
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
