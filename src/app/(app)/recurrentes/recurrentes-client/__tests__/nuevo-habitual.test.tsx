// @tests recurrentes/nuevo-habitual — #1236
// Antes: el botón para crear estaba oculto con el Hub activo y la única vía
// era el modal «Esto se repite» después de cada pedido.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { Recurrente } from '../types'

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: { id: 'u', role: 'ADMIN' } }, status: 'authenticated' }),
}))
vi.mock('@/lib/flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/flags')>()),
  pedidosV2Enabled: () => true,
}))

import { NuevoHabitual } from '../nuevo-habitual'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const pedro = {
  id: 'c1', nombre: 'Pedro Ruiz', telefono: '3110000000', direccion: 'Cra 1', barrio: 'Kennedy',
  negocios: [{ id: 'n1', nombre: 'Panadería Pedro Pan', direccion: 'Cll 2', barrio: 'Kennedy', linkUbicacion: null }],
}
const existente: Recurrente = {
  id: 'r-n1', activo: true, clienteId: null, negocioId: 'n1', cliente: null,
  negocio: { id: 'n1', nombre: 'Panadería Pedro Pan', cliente: { id: 'c1', nombre: 'Pedro Ruiz' } },
  cadaNDias: 7, tipo: 'ENVIO', canal: 'DOMICILIO', horaPreferida: null, productos: {},
  ultimaGeneracion: null, proxGeneracion: null, saltos: [], pausaHasta: null, notas: null,
}

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-14T15:00:00Z')) // lunes 14-dic, 10 a. m. Bogotá
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith('/api/clientes')) return json({ success: true, clientes: [pedro] })
    if (url === '/api/recurrentes' && init?.method === 'POST') return json({ success: true, recurrente: { id: 'nuevo' } }, 201)
    return json({ success: false }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function sumar(veces: number) {
  const mas = screen.getByRole('button', { name: /aumentar paca de agua/i })
  for (let i = 0; i < veces; i++) {
    fireEvent.mouseDown(mas)
    fireEvent.mouseUp(mas)
  }
}

async function elegir(nombre: RegExp) {
  fireEvent.change(screen.getByLabelText(/para quién/i), { target: { value: 'pedro' } })
  fireEvent.click(await screen.findByRole('button', { name: nombre }))
}

describe('Nuevo habitual (#1236)', () => {
  it('guarda un habitual de cliente con los datos del formulario', async () => {
    const onGuardado = vi.fn()
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={onGuardado} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.click(screen.getByRole('button', { name: /cada 2 días/i }))
    fireEvent.click(screen.getByRole('button', { name: /guardar habitual/i }))

    await waitFor(() => expect(onGuardado).toHaveBeenCalled())
    const post = fetchMock.mock.calls.find(([u, i]) => u === '/api/recurrentes' && i?.method === 'POST')!
    expect(JSON.parse(String(post[1].body))).toEqual({
      clienteId: 'c1', canal: 'DOMICILIO', cadaNDias: 2,
      proxGeneracion: '2026-12-15T05:00:00.000Z',
      productos: { pacaAgua: 3, pacaHielo: 0, botellon: 0, bolsaAgua: 0, bolsaHielo: 0 },
    })
    expect(onGuardado).toHaveBeenCalledWith(expect.objectContaining({ id: 'nuevo', nombre: 'Pedro Ruiz', primeraEntrega: '2026-12-15' }))
  })

  it('bloquea el guardado hasta confirmar que las cantidades se conservan para el negocio', async () => {
    const onGuardado = vi.fn()
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={onGuardado} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.change(screen.getByLabelText(/cantidad de paca de hielo/i), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    await elegir(/elegir el negocio panadería pedro pan/i)

    expect(screen.getByText(/cambiaste el destinatario a panadería pedro pan/i)).toBeInTheDocument()
    const guardar = screen.getByRole('button', { name: /guardar habitual/i })
    expect(guardar).toBeDisabled()
    fireEvent.click(guardar)
    expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/recurrentes' && i?.method === 'POST')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /conservar productos/i }))
    fireEvent.click(screen.getByRole('button', { name: /guardar habitual/i }))
    await waitFor(() => expect(onGuardado).toHaveBeenCalled())
    const post = fetchMock.mock.calls.find(([u, i]) => u === '/api/recurrentes' && i?.method === 'POST')!
    const body = JSON.parse(String(post[1].body))
    expect(body).toMatchObject({ negocioId: 'n1', productos: { pacaAgua: 3, pacaHielo: 1 } })
    expect(body).not.toHaveProperty('clienteId')
  })

  it('empezar de cero limpia cantidades y obliga a capturarlas de nuevo', async () => {
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.change(screen.getByLabelText(/cantidad de paca de hielo/i), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    await elegir(/elegir el negocio panadería pedro pan/i)

    fireEvent.click(screen.getByRole('button', { name: /empezar de cero/i }))
    expect(screen.getByLabelText(/cantidad de paca de agua/i)).toHaveValue(0)
    expect(screen.getByLabelText(/cantidad de paca de hielo/i)).toHaveValue(0)
    expect(screen.getByRole('button', { name: /guardar habitual/i })).toBeDisabled()
    sumar(3)
    expect(screen.getByRole('button', { name: /guardar habitual/i })).toBeEnabled()
  })

  it('no pregunta si no hay cantidades o se vuelve al mismo destinatario', async () => {
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    await elegir(/elegir el negocio panadería pedro pan/i)
    expect(screen.queryByRole('button', { name: /conservar productos/i })).toBeNull()
    sumar(3)
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }))
    await elegir(/elegir el negocio panadería pedro pan/i)
    expect(screen.queryByRole('button', { name: /conservar productos/i })).toBeNull()
    expect(screen.getByRole('button', { name: /guardar habitual/i })).toBeEnabled()
  })

  it('con menos de 3 unidades no deja guardar', async () => {
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(1)
    expect(screen.getByText(/al menos 3 unidades/i)).toBeTruthy()
    expect((screen.getByRole('button', { name: /guardar habitual/i }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('si el negocio ya tiene habitual lo avisa con enlace y no deja crear otro', async () => {
    render(<NuevoHabitual recurrentes={[existente]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir el negocio panadería pedro pan/i)
    expect(screen.getByText(/ya tiene un pedido habitual/i)).toBeTruthy()
    expect(screen.getByRole('link', { name: /ver y ajustar su habitual/i }).getAttribute('href')).toContain('/recurrentes/r-n1')
    expect(screen.queryByRole('button', { name: /guardar habitual/i })).toBeNull()
  })

  it('si el servidor responde 409 muestra que ya existe', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/clientes')) return json({ success: true, clientes: [pedro] })
      if (init?.method === 'POST') return json({ success: false, error: { message: 'existe' } }, 409)
      return json({}, 404)
    })
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.click(screen.getByRole('button', { name: /guardar habitual/i }))
    expect(await screen.findByText(/ya tiene un pedido habitual/i)).toBeTruthy()
  })

  it('si falla el servidor conserva lo escrito y deja reintentar', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('/api/clientes')) return json({ success: true, clientes: [pedro] })
      if (init?.method === 'POST') return json({ success: false }, 500)
      return json({}, 404)
    })
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.click(screen.getByRole('button', { name: /guardar habitual/i }))
    expect(await screen.findByText(/no se pudo guardar el habitual/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /intentar de nuevo/i })).toBeTruthy()
    expect((screen.getByLabelText(/cantidad de paca de agua/i) as HTMLInputElement).value).toBe('3')
  })

  it('una primera entrega en domingo pasa al lunes y lo avisa', async () => {
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    fireEvent.change(screen.getByLabelText(/primera entrega/i), { target: { value: '2026-12-20' } })
    expect(screen.getByText(/es domingo/i).textContent).toMatch(/lunes 21/i)
  })

  it('con la fecha de hoy tecleada no deja guardar y avisa desde cuándo (QA paso 7)', async () => {
    render(<NuevoHabitual recurrentes={[]} onCerrar={vi.fn()} onGuardado={vi.fn()} />)
    await elegir(/elegir pedro ruiz/i)
    sumar(3)
    fireEvent.change(screen.getByLabelText(/primera entrega/i), { target: { value: '2026-12-14' } })
    expect(screen.getByRole('button', { name: /guardar habitual/i })).toBeDisabled()
    expect(screen.getByText(/la primera entrega es desde mañana, martes 15 de diciembre/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /guardar habitual/i }))
    expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/recurrentes' && i?.method === 'POST')).toBe(false)
  })
})
