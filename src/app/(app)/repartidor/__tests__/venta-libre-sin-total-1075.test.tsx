// @tests #1075 — la venta libre del repartidor no calcula dinero con precios de respaldo.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/db/comando-ruta',async()=>await import('@/lib/db/__tests__/comando-ruta-mock'))
import { limpiarPruebasRuta, conservarComandoRuta } from '@/lib/db/__tests__/comando-ruta-mock'
const fetchResilient = vi.fn()
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: (...a: unknown[]) => fetchResilient(...a) }))
vi.mock('@/lib/db/offline', () => ({
  offlineDb: { pedidos: { where: () => ({ equals: () => ({ count: async () => 0 }) }) }, failedItems: { count: async () => 0, where: () => ({ equals: () => ({ toArray: async () => [] }) }) } },
  queuePedidoOffline: vi.fn(),
  leerColaPropia: vi.fn(async () => ({ pending: 0, failed: [] })),
}))
vi.mock('@/lib/db/sync', () => ({ syncWithServer: vi.fn() }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
let refrescar: () => void | Promise<void> = () => undefined
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: (fn: () => void | Promise<void>) => { refrescar = fn } }))
vi.mock('@/hooks/use-ahora', () => ({ useAhora: () => new Date('2026-12-02T15:00:00Z') }))
vi.mock('@/hooks/use-gps-capture', () => ({
  useGpsCapture: () => ({ coordinates: { lat: 6.2, lng: -75.5 }, error: null, loading: false, capture: vi.fn(), reset: vi.fn() }),
}))
vi.mock('@/lib/image-compress', () => ({ compressImage: vi.fn(async () => 'data:image/jpeg;base64,AAAA') }))
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: (...a: unknown[]) => toastError(...a) } }))
vi.mock('next/image', () => ({ default: (p: { alt: string }) => <span>{p.alt}</span> }))

import { RepartidorClient } from '../repartidor-client'
import { leerColaPropia } from '@/lib/db/offline'

const EMBARQUE = { id: 'e1', numero: 187, numeroDia: 4, numeroViajeDia: 1, estado: 'EN_RUTA', pacasAgua: 0, pacasHielo: 0, pedidos: [] }

function abrirVentaLibre(userId="qa-actor") {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, productos: [] }) })))
  const vista=render(<RepartidorClient userId={userId} trabajador={{ id: 't1', nombre: 'Juan' }} embarque={EMBARQUE} userRole="ADMIN" />)
  fireEvent.click(screen.getByTestId('btn-venta-libre'))
  return vista
}

beforeEach(() => { limpiarPruebasRuta(); vi.clearAllMocks(); vi.mocked(leerColaPropia).mockResolvedValue({pending:0,failed:[]}); fetchResilient.mockResolvedValue({ status: 'ok', statusCode: 200, data: { success: true } }) })

it('#1362: al cambiar de actor no muestra el rechazo o conteo del anterior', async () => {
  const fallo={id:1362,ownerId:'qa-actor',url:'/api/pedidos/venta-libre',method:'POST' as const,body:'{}',offlineId:'solo-a',localEndpoint:'venta-libre',attempts:1,lastError:'Revisión',firstAttemptAt:new Date(),failedAt:new Date()}
  vi.mocked(leerColaPropia).mockImplementation(async (actor) => actor==='qa-actor' ? {pending:2,failed:[fallo]} : {pending:0,failed:[]})
  const vista=abrirVentaLibre()
  expect(await screen.findByText(/Ref. solo-a/)).toBeTruthy()
  expect(screen.getByText('2 pendientes')).toBeTruthy()
  vista.rerender(<RepartidorClient userId="otro-actor" trabajador={{id:'t2',nombre:'Otro'}} embarque={EMBARQUE} userRole="REPARTIDOR"/>)
  await waitFor(()=>expect(leerColaPropia).toHaveBeenCalledWith('otro-actor'))
  expect(screen.queryByText(/Ref. solo-a/)).toBeNull()
  expect(screen.queryByText('2 pendientes')).toBeNull()
})

describe('#1075 · venta libre del repartidor sin total inventado', () => {
  it('con productos dice «Se calcula al confirmar» y no muestra una cifra de dinero', async () => {
    abrirVentaLibre()
    fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
    fireEvent.click(screen.getByTestId('producto-PACA_AGUA-mas'))
    fireEvent.click(screen.getByTestId('producto-PACA_AGUA-mas'))
    expect(screen.getByTestId('venta-libre-total-pendiente')).toHaveTextContent('Se calcula al confirmar')
    expect(document.body.textContent).not.toMatch(/19[.,]500|6[.,]500/)
    expect(screen.getByTestId('venta-libre-pagos-ayuda')).toHaveTextContent('El sistema calcula el total y el saldo al guardar')
  })

  it('sin productos muestra «—» y avisa que falta al menos un producto', async () => {
    abrirVentaLibre()
    expect(await screen.findByTestId('venta-libre-total-pendiente')).toHaveTextContent('—')
    await waitFor(()=>expect(screen.getByRole('button',{name:/Registrar Venta/})).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: /Registrar Venta/ }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Agrega al menos un producto'))
    expect(fetchResilient).not.toHaveBeenCalled()
  })
})

describe('venta libre incierta #452',()=>{
  it('normal: 500 congela payload, salir y recargar permite verificar misma venta',async()=>{
    fetchResilient.mockResolvedValueOnce({status:'error',statusCode:500,error:'sin confirmar'})
    const primera=abrirVentaLibre()
    for(let i=0;i<3;i++)fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
    fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'qa.jpg',{type:'image/jpeg'})]}})
    await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
    await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).toHaveTextContent('Verificar la misma venta'))
    expect(screen.getByTestId('producto-PACA_AGUA-mas').closest('fieldset')?.disabled).toBe(true)
    const original=JSON.stringify(fetchResilient.mock.calls[0][1].body)
    fireEvent.click(screen.getByRole('button',{name:/Salir y verificar después/}))
    primera.unmount()
    abrirVentaLibre()
    await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).toHaveTextContent('Verificar la misma venta'))
    fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
    await waitFor(()=>expect(fetchResilient).toHaveBeenCalledTimes(2))
    expect(JSON.stringify(fetchResilient.mock.calls[1][1].body)).toBe(original)
  })

  it('tras terminar/cambiar misión, solo el actor puede verificar el comando anterior sin una ruta abierta',async()=>{
    const body={offlineId:'qa-anterior',pedidoOrigenId:'origen',items:[{producto:'PACA_AGUA',cantidad:4}],gpsLat:6.2,gpsLng:-75.5,entregado:false}
    await conservarComandoRuta({ownerId:'qa-actor',embarqueId:'viaje-cerrado',accion:'venta-libre',url:'/api/pedidos/venta-libre',offlineId:'qa-anterior',body,etiqueta:'Venta adicional · viaje anterior'})
    const fetch=vi.fn(async()=>({ok:true,json:async()=>({success:true,deduped:true})}))
    vi.stubGlobal('fetch',fetch)
    const otra=render(<RepartidorClient userId="otro-actor" trabajador={{id:'t1',nombre:'Otro'}} embarque={null} userRole="REPARTIDOR"/>)
    // El listado del actor se hidrata de forma asíncrona. Verificar la ausencia
    // tras resolver efectos evita un falso verde durante la carga inicial.
    await act(async () => {})
    expect(screen.queryByText(/Pendientes de viajes anteriores/)).toBeNull()
    expect(screen.queryByText(/Ref. qa-anterior/)).toBeNull()
    expect(screen.queryByRole('button',{name:'Verificar operación pendiente'})).toBeNull()
    expect(fetch).not.toHaveBeenCalledWith('/api/pedidos/venta-libre',expect.anything())
    otra.unmount()
    render(<RepartidorClient userId="qa-actor" trabajador={{id:'t1',nombre:'Juan'}} embarque={null} userRole="REPARTIDOR"/>)
    // La lista y la tarjeta leen el comando en efectos distintos: esperar la
    // referencia del comando real, no asumir que llegó junto con el encabezado.
    expect(await screen.findByText(/Ref. qa-anterior/)).toBeTruthy()
    expect(screen.getByText(/Pendientes de viajes anteriores/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'Verificar operación pendiente'}))
    await waitFor(()=>expect(screen.queryByText(/Ref. qa-anterior/)).toBeNull())
    expect(fetch).toHaveBeenCalledWith('/api/pedidos/venta-libre',expect.objectContaining({body:JSON.stringify(body),headers:expect.objectContaining({'X-Bambu-Owner-Id':'qa-actor'})}))
  })

  it('extra: otra sesión no ve ni reenvía el comando, misma sesión lo recupera desde panel',async()=>{
    const body={offlineId:'qa-extra',pedidoOrigenId:'origen',items:[{producto:'PACA_AGUA',cantidad:4}],gpsLat:6.2,gpsLng:-75.5,entregado:false}
    await conservarComandoRuta({ownerId:'qa-actor',embarqueId:'e1',accion:'venta-libre',targetId:'origen',url:'/api/pedidos/venta-libre',offlineId:'qa-extra',body,etiqueta:'Venta adicional'})
    const otra=abrirVentaLibre('otro-actor')
    expect(document.body.textContent).not.toContain('qa-extra')
    otra.unmount()
    const f=vi.fn(async()=>({ok:true,json:async()=>({success:true,deduped:true})}))
    vi.stubGlobal('fetch',f)
    render(<RepartidorClient userId="qa-actor" trabajador={{id:'t1',nombre:'Juan'}} embarque={EMBARQUE} userRole="REPARTIDOR"/>)
    await waitFor(()=>expect(screen.getByText(/Ref. qa-extra/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button',{name:'Verificar operación pendiente'}))
    await waitFor(()=>expect(screen.queryByText(/Ref. qa-extra/)).toBeNull())
    expect(f).toHaveBeenCalledWith('/api/pedidos/venta-libre',expect.objectContaining({body:JSON.stringify(body)}))
  })
})

it('venta anónima encolada durable permite otra independiente con clave distinta',async()=>{
 fetchResilient.mockImplementationOnce(async(_u,o)=>({status:'offline',localId:o.body.offlineId,reason:'network'}))
 const a=abrirVentaLibre()
 fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'qa.jpg',{type:'image/jpeg'})]}})
 await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).not.toBeDisabled())
 fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
 await waitFor(()=>expect(screen.queryByTestId('btn-guardar-venta-libre')).toBeNull())
 const refA=fetchResilient.mock.calls[0][1].body.offlineId; a.unmount()
 abrirVentaLibre()
 fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'qa.jpg',{type:'image/jpeg'})]}})
 await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).not.toBeDisabled())
 fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
 await waitFor(()=>expect(fetchResilient).toHaveBeenCalledTimes(2))
 expect(fetchResilient.mock.calls[1][1].body.offlineId).not.toBe(refA)
})
it('venta 409 tras incertidumbre se preserva en revisión y permite solo otra venta independiente explícita',async()=>{
 fetchResilient.mockResolvedValueOnce({status:'error',statusCode:500,error:'sin confirmar'}).mockResolvedValueOnce({status:'error',statusCode:409,error:'requiere revisión'})
 const a=abrirVentaLibre()
 fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'qa.jpg',{type:'image/jpeg'})]}})
 await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).not.toBeDisabled())
 fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
 await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).toHaveTextContent('Verificar la misma venta'))
 fireEvent.click(screen.getByTestId('btn-guardar-venta-libre'))
 await waitFor(()=>expect(screen.getByText(/Venta en revisión/)).toBeTruthy())
 expect(screen.getByTestId('btn-guardar-venta-libre')).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:/Salir y verificar después/}))
 vi.spyOn(window,'confirm').mockReturnValueOnce(true)
 fireEvent.click(screen.getByRole('button',{name:'Continuar otra venta independiente'}))
 await waitFor(()=>expect(screen.queryByRole('button',{name:'Continuar otra venta independiente'})).toBeNull())
 expect(await screen.findByText(/En revisión: Venta libre/)).toBeTruthy()
 a.unmount()
 abrirVentaLibre()
 await waitFor(()=>expect(screen.getByTestId('btn-guardar-venta-libre')).toHaveTextContent('Registrar Venta'))
})

describe('#1362 refresco de ruta protegido', () => {
  const pedido = {
    id: 'p1', numero: 42, clienteId: 'c1', nombreCli: 'Cliente QA protegido',
    cliente: { id: 'c1', nombre: 'Cliente QA protegido', telefono: '3000000001' },
    estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', estadoPago: 'PENDIENTE', origen: 'PEDIDO',
    total: 23000, saldo: 23000, totalPagado: 0,
    items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 0, precio: 2300, subtotal: 23000 }],
    cPacaAguaPed: 10, cPacaHieloPed: 0, cBotellonFabPed: 0, cBotellonDomPed: 0, cBolsaAguaPed: 0, cBolsaHieloPed: 0,
  }
  const ruta = { ...EMBARQUE, pedidos: [pedido] }
  const respuesta = (e = ruta, bloqueado = false) => ({ ok: true, status: 200, json: async () => ({ success: true, embarque: e, preciosOcultos: bloqueado }) })
  function montar(primera: Promise<unknown>, ultima: unknown) {
    const respuestas = [primera, Promise.resolve(ultima)]
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/botellones')
      ? { ok: true, json: async () => ({ success: true, recogidas: [] }) }
      : respuestas.shift()))
    return render(<RepartidorClient userId="qa-actor" trabajador={{ id: 't1', nombre: 'Juan' }} embarque={ruta} userRole="REPARTIDOR" />)
  }
  it('descubre viaje desde null y reemplaza el cerrado por el siguiente sin recargar', async () => {
    const next = { ...ruta, id: 'e2', numero: 193, numeroDia: 7, numeroViajeDia: 2, pacasAgua: 31 }
    const respuestas = [
      { success: true, embarque: ruta, preciosOcultos: false, deudasRuta: {} },
      { success: true, embarque: null, preciosOcultos: false, deudasRuta: {} },
      { success: true, embarque: next, preciosOcultos: false, deudasRuta: {} },
    ]
    const fetchMock = vi.fn(async (url: string) => url.endsWith('/botellones')
      ? { ok: true, json: async () => ({ success: true, recogidas: [] }) }
      : { ok: true, json: async () => respuestas.shift() })
    vi.stubGlobal('fetch', fetchMock)
    render(<RepartidorClient userId="qa-actor" trabajador={{ id: 't1', nombre: 'Juan' }} embarque={null} userRole="REPARTIDOR" />)
    expect(screen.getByText('Sin embarque abierto')).toBeTruthy()
    await act(async () => { await refrescar() })
    expect(screen.getByText('Embarque 1')).toBeTruthy()
    expect(screen.getByTestId('estado-viaje-activo')).toHaveTextContent('EN RUTA')
    await act(async () => { await refrescar() })
    expect(screen.getByText('Sin embarque abierto')).toBeTruthy()
    await act(async () => { await refrescar() })
    expect(screen.getByText('Embarque 2')).toBeTruthy()
    expect(screen.queryByText('Embarque 1')).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith('/api/embarques?miRuta=true', expect.objectContaining({ cache: 'no-store' }))
  })
  it('200 antiguo no repuebla ruta después de 403; nueva lectura válida la recupera', async () => {
    let resolver!: (value: unknown) => void
    montar(new Promise(r => { resolver = r }), { ok: false, status: 403 })
    expect(screen.getByText(/Cliente QA protegido/)).toBeTruthy()
    let anterior!: void | Promise<void>
    act(() => { anterior = refrescar() })
    await act(async () => { await refrescar() })
    expect(screen.getByText('Sin embarque abierto')).toBeTruthy()
    await act(async () => { resolver(respuesta()); await anterior })
    expect(screen.queryByText(/Cliente QA protegido/)).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/botellones') ? { ok: true, json: async () => ({ success: true, recogidas: [] }) } : respuesta()))
    await act(async () => { await refrescar() })
    expect(screen.getByText(/Cliente QA protegido/)).toBeTruthy()
  })
  it('máscara reciente no se pierde por respuesta anterior', async () => {
    const oculto = { ...ruta, pedidos: [{ ...pedido, total: 0, saldo: 0, items: [{ ...pedido.items[0], precio: 0, subtotal: 0 }] }] }
    let resolver!: (value: unknown) => void
    montar(new Promise(r => { resolver = r }), respuesta(oculto, true))
    expect(screen.getByTestId('repartidor-total-pedido')).toBeTruthy()
    let anterior!: void | Promise<void>
    act(() => { anterior = refrescar() })
    await act(async () => { await refrescar() })
    expect(screen.getByTestId('repartidor-total-pedido')).toHaveTextContent('$**')
    await act(async () => { resolver(respuesta()); await anterior })
    expect(screen.getByTestId('repartidor-total-pedido')).toHaveTextContent('$**')
    expect(screen.getByText(/Cliente QA protegido/)).toBeTruthy()
  })
  it('remontaje de otra identidad no conserva respuesta de la ruta anterior', async () => {
    let resolver!: (value: unknown) => void
    const anterior = montar(new Promise(r => { resolver = r }), respuesta())
    let pendiente!: void | Promise<void>
    act(() => { pendiente = refrescar() })
    anterior.unmount()
    render(<RepartidorClient key="otro-actor:sin-ruta" userId="otro-actor" trabajador={{ id:'t2',nombre:'Otro' }} embarque={null} userRole="REPARTIDOR" />)
    await act(async () => { resolver(respuesta()); await pendiente })
    expect(screen.queryByText(/Cliente QA protegido/)).toBeNull()
    expect(screen.getByText('Sin embarque abierto')).toBeTruthy()
  })
  it('401 elimina ruta visible sin borrar el comando durable del dueño', async () => {
    await conservarComandoRuta({ ownerId: 'qa-actor', embarqueId: 'e1', accion: 'venta-libre', url:'/api/pedidos/venta-libre', offlineId:'qa-1362-pendiente', body:{offlineId:'qa-1362-pendiente'}, etiqueta:'Venta libre' })
    montar(Promise.resolve({ok:false,status:401}), {ok:false,status:401})
    await act(async () => { await refrescar() })
    expect(screen.queryByText(/Cliente QA protegido/)).toBeNull()
    await waitFor(() => expect(screen.getByText(/Ref. qa-1362-pendiente/)).toBeTruthy())
  })
})
