// @tests #318 — hoja «Entregado» del repartidor: cobro + foto + GPS automático.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/db/comando-ruta',async()=>await import('@/lib/db/__tests__/comando-ruta-mock'))
import { limpiarPruebasRuta } from '@/lib/db/__tests__/comando-ruta-mock'
const fetchResilient = vi.fn()
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: (...a: unknown[]) => fetchResilient(...a) }))
const capturarGps = vi.fn()
vi.mock('@/lib/gps-silencioso', () => ({ capturarGpsSilencioso: (...a: unknown[]) => capturarGps(...a) }))
vi.mock('@/lib/image-compress', () => ({ compressImage: vi.fn(async () => 'data:image/jpeg;base64,AAAA') }))
const toastWarning = vi.fn()
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warning: (...a: unknown[]) => toastWarning(...a) } }))
vi.mock('next/image', () => ({ default: (p: { alt: string }) => <span>{p.alt}</span> }))

import { EntregaCobroSheet, type PedidoParaEntregar } from '../entrega-cobro-sheet'

const PEDIDO: PedidoParaEntregar = {
  id: 'p1', numero: 7, clienteId: 'c1', nombre: 'Doña Marta', saldo: 100_000, promesaPagoFecha: null,
  items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 0 }],
}
const EMB = { id: 'e1', estado: 'EN_RUTA' }

function abrir(over: Partial<PedidoParaEntregar> = {}, props: Record<string, unknown> = {}) {
  const onDone = vi.fn()
  const onClose = vi.fn()
  const vista=render(<EntregaCobroSheet userId="qa-actor" pedido={{ ...PEDIDO, ...over }} embarque={EMB} onClose={onClose} onDone={onDone} {...props} />)
  return { onDone, onClose, unmount:vista.unmount }
}

async function tomarFoto() {
  const input = screen.getByTestId('entrega-foto-input') as HTMLInputElement
  const file = new File(['x'], 'f.jpg', { type: 'image/jpeg' })
  fireEvent.change(input, { target: { files: [file] } })
  await waitFor(() => expect(screen.getByTestId('entrega-foto-btn').textContent).toContain('Foto lista'))
}

beforeEach(() => {
  limpiarPruebasRuta(); vi.clearAllMocks()
  capturarGps.mockResolvedValue({ lat: 6.2, lng: -75.5, accuracy: 10 })
  fetchResilient.mockResolvedValue({ status: 'ok', statusCode: 200, data: { success: true } })
  // #1224: la hoja relee las deudas del cliente al abrirse; por defecto, no debe nada más.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, deudas: null }) })))
})

describe('EntregaCobroSheet (#318)', () => {
  it('cobro completo: monto sugerido = saldo; con foto, un toque envía entrega + cobro + GPS al embarque de la ruta', async () => {
    const { onDone } = abrir()
    expect((screen.getByTestId('cobro-monto') as HTMLInputElement).value).toBe('100000')
    const boton = screen.getByTestId('entrega-confirmar') as HTMLButtonElement
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('Ubicación lista'))
    expect(boton.disabled).toBe(true) // falta la foto
    await tomarFoto()
    expect(boton.disabled).toBe(false)
    fireEvent.click(boton)
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    const [url, opts] = fetchResilient.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/pedidos/p1/entrega')
    expect(opts.body).toMatchObject({
      itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 10 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 100_000 }],
      embarqueId: 'e1', embarqueEntregaId: 'e1', gpsLat: 6.2, gpsLng: -75.5,
    })
    expect(typeof opts.body.offlineId).toBe('string')
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ pedidoId: 'p1', offline: false }))
  })

  it('cobro parcial SIN deuda aceptada: bloquea la entrega y ofrece «No entregar»', async () => {
    abrir()
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '60000' } })
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('cobro-mensaje').textContent).toContain('no autorizó')
    expect(screen.getByTestId('entrega-no-entregar')).toBeTruthy()
  })

  it('cobro parcial CON deuda aceptada: permite «Entregar y dejar parcial» y avisa lo que queda', async () => {
    abrir({ promesaPagoFecha: '2026-11-01T00:00:00.000Z' })
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '60000' } })
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    const boton = screen.getByTestId('entrega-confirmar') as HTMLButtonElement
    expect(boton.disabled).toBe(false)
    expect(boton.textContent).toContain('dejar parcial')
    expect(screen.getByTestId('cobro-mensaje').textContent).toContain('parcial')
  })

  it('sin cobro con deuda aceptada: «dejar fiado» y no envía pagos', async () => {
    abrir({ promesaPagoFecha: '2026-11-01T00:00:00.000Z' })
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '' } })
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    const boton = screen.getByTestId('entrega-confirmar')
    expect(boton.textContent).toContain('fiado')
    fireEvent.click(boton)
    await waitFor(() => expect(fetchResilient).toHaveBeenCalled())
    const body = (fetchResilient.mock.calls[0][1] as { body: Record<string, unknown> }).body
    expect(body.pagos).toEqual([])
    expect(body.embarqueId).toBeUndefined()
  })

  it('el cobro nunca supera lo que se debe', async () => {
    abrir()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '9999999' } })
    expect(screen.getByTestId('cobro-mensaje').textContent).toContain('pagado')
  })

  it('sin GPS: exige un motivo, no trabaja al repartidor, y lo envía como justificación', async () => {
    capturarGps.mockResolvedValue(null)
    abrir()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-motivo')).toBeTruthy())
    await tomarFoto()
    const boton = screen.getByTestId('entrega-confirmar') as HTMLButtonElement
    expect(boton.disabled).toBe(true)
    fireEvent.change(screen.getByTestId('entrega-gps-motivo'), { target: { value: 'Dentro de un edificio' } })
    expect(boton.disabled).toBe(false)
    fireEvent.click(boton)
    await waitFor(() => expect(fetchResilient).toHaveBeenCalled())
    const body = (fetchResilient.mock.calls[0][1] as { body: Record<string, unknown> }).body
    expect(body.gpsJustificacion).toBe('Dentro de un edificio')
    expect(body.gpsLat).toBeUndefined()
  })

  it('sin red: queda encolado y se avisa como offline', async () => {
    fetchResilient.mockResolvedValue({ status: 'offline', localId: 'x', reason: 'network' })
    const { onDone } = abrir()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ pedidoId: 'p1', offline: true }))
  })

  it('si la oficina ya lo había entregado y el cobro no se registró, lo advierte en voz alta', async () => {
    fetchResilient.mockResolvedValue({ status: 'ok', statusCode: 200, data: { success: true, deduped: true, pagosNoAplicados: true } })
    abrir()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(toastWarning).toHaveBeenCalled())
    expect(String(toastWarning.mock.calls[0][0])).toContain('NO se registró')
  })

  it('precios ocultos: no hay sección de cobro y solo entrega', async () => {
    abrir({}, { preciosOcultos: true })
    expect(screen.queryByTestId('cobro-monto')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    const boton = screen.getByTestId('entrega-confirmar') as HTMLButtonElement
    expect(boton.textContent).toBe('Entregar')
    fireEvent.click(boton)
    await waitFor(() => expect(fetchResilient).toHaveBeenCalled())
    expect((fetchResilient.mock.calls[0][1] as { body: Record<string, unknown> }).body.pagos).toEqual([])
  })

  it('#429: sin señal puede entregar el pedido B mientras A está en cola; A conserva su referencia',async()=>{
    fetchResilient.mockImplementationOnce(async(_u,o)=>({status:'offline',localId:o.body.offlineId,reason:'network'}))
    const a=abrir()
    await waitFor(()=>expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto();fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(()=>expect(a.onDone).toHaveBeenCalled())
    const refA=fetchResilient.mock.calls[0][1].body.offlineId
    a.unmount()
    const b=abrir({id:'p2',numero:8})
    await waitFor(()=>expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto();fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(()=>expect(b.onDone).toHaveBeenCalled())
    expect(fetchResilient.mock.calls[1][1].body.offlineId).not.toBe(refA)
    b.unmount()
    abrir()
    await waitFor(()=>expect(screen.getByTestId('entrega-confirmar')).toHaveTextContent('Verificar la misma entrega'))
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(()=>expect(fetchResilient).toHaveBeenCalledTimes(3))
    expect(fetchResilient.mock.calls[2][1].body.offlineId).toBe(refA)
  })

  it('#429: salir y recargar tras resultado incierto conserva el comando y lo verifica sin nueva foto', async () => {
    fetchResilient.mockResolvedValueOnce({status:'error',error:'sin confirmar',statusCode:500})
    const primero=abrir()
    await waitFor(()=>expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(()=>expect(screen.getByTestId('entrega-confirmar')).toHaveTextContent('Verificar la misma entrega'))
    fireEvent.click(screen.getByRole('button',{name:/Salir y verificar después/}))
    expect(primero.onClose).toHaveBeenCalled()
    const original=JSON.stringify(fetchResilient.mock.calls[0][1].body)
    primero.unmount()
    const segundo=abrir()
    await waitFor(()=>expect(screen.getByTestId('entrega-confirmar')).toHaveTextContent('Verificar la misma entrega'))
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(()=>expect(segundo.onDone).toHaveBeenCalled())
    expect(JSON.stringify(fetchResilient.mock.calls[1][1].body)).toBe(original)
  })

  it('#429: una entrega completa debe mostrar saldo contractual cuando no coincide la suma lineal',async()=>{
    abrir({saldo:10200,totalPagado:0,items:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:0,precio:1000}]})
    expect(screen.getByTestId('cobro-debe').textContent?.replace(/[^0-9]/g,'')).toBe('10200')
  })

  it('un reintento tras un error reutiliza el mismo offlineId (no cobra dos veces)', async () => {
    fetchResilient.mockResolvedValueOnce({ status: 'error', error: 'falló', statusCode: 500 })
    abrir()
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByTestId('cobro-monto').closest('fieldset')?.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(2))
    const comandos = fetchResilient.mock.calls.map((c) => (c[1] as { body: { offlineId: string } }).body)
    expect(comandos[0]).toEqual(comandos[1])
  })
})

// #1224: el cliente ya debía otros pedidos. Datos de la maqueta aprobada: Pedro debe #1001 (8 dic, $10.000) y
// #1050 (10 dic, $6.000); hoy Juan le entrega #2100 por $10.000 en el embarque #45.
describe('EntregaCobroSheet con otras deudas (#1224)', () => {
  const deuda = (id: string, numero: number, fecha: string, saldo: number) => ({ id, numero, fecha, total: saldo, totalPagado: 0, saldo, factura: null })
  const DEUDAS = { anteriores: [deuda('a', 1001, '2026-12-08T15:00:00.000Z', 10_000), deuda('b', 1050, '2026-12-10T15:00:00.000Z', 6_000)], posteriores: [] }
  const PEDRO: Partial<PedidoParaEntregar> = { id: 'p2100', numero: 2100, nombre: 'Pedro Pérez', saldo: 10_000, deudas: DEUDAS }
  const digitos = (t: string | null | undefined) => (t ?? '').replace(/\D/g, '')
  const fetchGlobal = vi.fn()

  beforeEach(() => {
    fetchGlobal.mockResolvedValue({ ok: true, json: async () => ({ success: true, deudas: DEUDAS }) })
    vi.stubGlobal('fetch', fetchGlobal)
  })

  const abrirPedro = (over: Partial<PedidoParaEntregar> = {}) =>
    abrir({ ...PEDRO, ...over }, { embarque: { ...EMB, numero: 45 }, recibidoPor: 'Juan' })

  it('caso A: paga lo de hoy → abona #1001, se puede entregar sin promesa y envía todo lo recibido', async () => {
    abrirPedro()
    await waitFor(() => expect(fetchGlobal).toHaveBeenCalledWith('/api/pedidos/p2100/entrega/deudas', expect.anything()))
    expect(digitos(screen.getByTestId('cobro-debia-antes').textContent)).toBe('16000')
    expect(screen.getByTestId('cobro-reparto-1001').textContent).toContain('Pagado')
    expect(screen.getByTestId('cobro-reparto-1050').textContent).toMatch(/Quedan \$\s?6\.000/)
    expect(screen.getByTestId('cobro-reparto-hoy').textContent).toContain('Quedan')
    expect(screen.getByTestId('cobro-mensaje').textContent).toContain('no sube')
    expect(screen.getByTestId('cobro-recibido-por').textContent).toContain('Juan')
    expect(screen.getByTestId('cobro-recibido-por').textContent).toContain('#45')
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    const boton = screen.getByTestId('entrega-confirmar') as HTMLButtonElement
    expect(boton.disabled).toBe(false)
    expect(boton.textContent).toContain('Cobrar')
    fireEvent.click(boton)
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    const [, opts] = fetchResilient.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect(opts.body).toMatchObject({ pagos: [{ metodo: 'EFECTIVO', monto: 10_000 }], embarqueId: 'e1' })
  })

  it('caso B: paga menos sin deuda aceptada → bloquea, dice cuánto falta y pide devolver el dinero', async () => {
    abrirPedro()
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '5000' } })
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('cobro-mensaje').textContent).toContain('no autorizó')
    expect(digitos(screen.getByTestId('cobro-devolver').textContent)).toBe('5000')
    expect(screen.getByTestId('entrega-no-entregar')).toBeTruthy()
  })

  it('paga de más: no hay tope, lo que sobra se muestra a favor del cliente y se envía completo', async () => {
    abrirPedro()
    fireEvent.change(screen.getByTestId('cobro-monto'), { target: { value: '30000' } })
    expect(digitos(screen.getByTestId('cobro-sobrante').textContent)).toBe('4000')
    await waitFor(() => expect(screen.getByTestId('entrega-gps-estado').textContent).toContain('lista'))
    await tomarFoto()
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    const [, opts] = fetchResilient.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect(opts.body).toMatchObject({ pagos: [{ metodo: 'EFECTIVO', monto: 30_000 }] })
  })

  it('si la oficina cobró algo después de cargar la ruta, avisa que el reparto cambió y usa lo nuevo', async () => {
    fetchGlobal.mockResolvedValue({ ok: true, json: async () => ({ success: true, deudas: { anteriores: [DEUDAS.anteriores[1]], posteriores: [] } }) })
    abrirPedro()
    await waitFor(() => expect(screen.getByTestId('cobro-deudas-cambio')).toBeTruthy())
    expect(screen.queryByTestId('cobro-reparto-1001')).toBeNull()
  })

  it('si no se pueden leer las deudas, ofrece reintentar y sigue con lo cargado al abrir la ruta', async () => {
    fetchGlobal.mockRejectedValueOnce(new Error('red'))
    abrirPedro()
    await waitFor(() => expect(screen.getByTestId('cobro-deudas-error')).toBeTruthy())
    expect(screen.getByTestId('cobro-reparto-1001')).toBeTruthy()
    fireEvent.click(screen.getByText('Reintentar'))
    await waitFor(() => expect(fetchGlobal).toHaveBeenCalledTimes(2))
  })

  it('con BONO no hay reparto (va al pedido de hoy como antes)', async () => {
    abrirPedro()
    fireEvent.click(screen.getByTestId('cobro-metodo-BONO'))
    expect(screen.queryByTestId('cobro-reparto')).toBeNull()
  })

  it('con los precios ocultos no consulta deudas ni muestra montos', async () => {
    abrir({ ...PEDRO }, { embarque: { ...EMB, numero: 45 }, recibidoPor: 'Juan', preciosOcultos: true })
    expect(screen.queryByTestId('cobro-monto')).toBeNull()
    expect(fetchGlobal).not.toHaveBeenCalled()
  })
})

describe('#429: cantidades físicas y medios mixtos', () => {
  const parcial: Partial<PedidoParaEntregar> = {
    saldo: 17500, totalPagado: 0, items: [{ producto: 'PACA_AGUA', cantPedido: 7, cantEntrega: 0, precio: 2500 }],
  }
  it('entrega cinco de siete; $12.500 y dos pendientes, sin inventar un fiado', async () => {
    abrir(parcial)
    fireEvent.click(screen.getByTestId('entrega-editar-cantidades'))
    fireEvent.change(screen.getByTestId('entrega-cantidad-PACA_AGUA'), { target: { value: '5' } })
    expect((screen.getByTestId('cobro-monto') as HTMLInputElement).value).toBe('12500')
    expect(screen.getByTestId('entrega-pendiente').textContent).toContain('queda pendiente')
    await tomarFoto()
    await waitFor(() => expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    expect(fetchResilient.mock.calls[0][1].body).toMatchObject({
      itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 5 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 12500 }],
      cantidadesEsperadas: [{ producto: 'PACA_AGUA', cantPedido: 7, cantEntrega: 0 }],
    })
  })

  it('preserva los dos medios del cobro sin omitir foto/GPS', async () => {
    abrir(parcial)
    fireEvent.click(screen.getByTestId('cobro-mixto'))
    fireEvent.change(screen.getByTestId('cobro-mixto-EFECTIVO'), { target: { value: '10000' } })
    fireEvent.change(screen.getByTestId('cobro-mixto-NEQUI'), { target: { value: '7500' } })
    await tomarFoto()
    await waitFor(() => expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('entrega-confirmar'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    expect(fetchResilient.mock.calls[0][1].body).toMatchObject({
      pagos: [{ metodo: 'EFECTIVO', monto: 10000 }, { metodo: 'NEQUI', monto: 7500 }],
      fotoEntrega: 'data:image/jpeg;base64,AAAA', gpsLat: 6.2,
    })
  })
})

it('#451: si no quiere el resto pide consentimiento, no autoriza una nota de crédito', async () => {
  abrir({ saldo: 17500, totalPagado: 0, items: [{ producto: 'PACA_AGUA', cantPedido: 7, cantEntrega: 0, precio: 2500 }] })
  fireEvent.click(screen.getByTestId('entrega-editar-cantidades'))
  fireEvent.change(screen.getByTestId('entrega-cantidad-PACA_AGUA'), { target: { value: '5' } })
  fireEvent.click(screen.getByLabelText('El cliente ya no las quiere'))
  await tomarFoto()
  expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByTestId('entrega-reduccion-aceptado'), { target: { value: 'Marta' } })
  await waitFor(() => expect((screen.getByTestId('entrega-confirmar') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByTestId('entrega-confirmar'))
  await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
  expect(fetchResilient.mock.calls[0][1].body).toMatchObject({
    reduccionSolicitada: { aceptadoPor: 'Marta' },
    itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 5 }],
  })
})
