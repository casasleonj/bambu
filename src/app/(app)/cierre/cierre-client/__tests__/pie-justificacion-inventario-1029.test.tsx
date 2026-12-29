// @tests #1029 HU-03-B (QA corta PR #1316, caso 1) — si el inventario no cuadra, el pie del cierre no se da por listo
// y su botón lleva al campo «¿Por qué no cuadra?»; con la explicación escrita vuelve «Listo para cerrar el día».
// (Cabecera copiada del arnés de stock-conteo-cierre-1029.)
// Fija lo que viaja en el POST /api/cierre (stockFin*), que es el inicial del día siguiente y el stock del Dashboard:
// una consulta nunca viaja. Regla del PO (11-dic): sin producción reportada ni «ese día no se produjo» no se cierra
// (solo en días donde se puede reportar producción; fuera de esa ventana se conserva el comportamiento anterior).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CierreClient from '../index'
import { llenarConteosReporte } from './llenar-conteos-reporte'
import { usePollingRefetch } from '@/hooks/use-polling-refetch'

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

const fetchMock = vi.fn()
const montarCon = (cierre: unknown, status='COMPLETO') => {
  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST' && url === '/api/cierre') return { ok: true, status: 201, json: async () => ({ cierre: { netoCaja: 15000 } }) }
    if (String(url).startsWith('/api/trabajadores')) return { ok: true, status: 200, json: async () => ({ trabajadores: [] }) }
    return {
      ok: true, status: 200,
      json: async () => String(url).startsWith('/api/config') ? { config: { valor: '10000', updatedAt: '2026-03-14T12:00:00.000Z' } }
        : url === '/api/cierre/last' ? { cierre: null }
        : url === '/api/cierre/pendientes' ? { hoy: FECHA, dias: [] }
        : { cierre, status, embarquesPendientes: [] },
    }
  })
}
beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })


const calculo = { conteo: 118, salidas: 10, entradas: 0, calculado: 108, valor: 108, negativoPor: 0, esCalculado: true,
  sellador: 'Sellador', selladorId: 't1', turno: 'MANANA', produccionId: 'p1', producto: 'PACA_AGUA',
  conteoAt: '2026-03-14T17:00:00.000Z', conteoAtAproximada: false, conteosDelDia: [] }
const noCuadra = { ...conProduccion, produccion: { ...conProduccion.produccion, stockFinAgua: 108 }, inventario: { PACA_AGUA: calculo } }

describe('#1029 HU-03-B — pie del cierre cuando el inventario no cuadra', () => {
  it('no se da por listo: el botón lleva al campo y, con la explicación, vuelve «Listo para cerrar el día»', async () => {
    montarCon(noCuadra)
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    // QA corta 14800464 (obs.): mientras el pie pida un paso anterior, no ofrece «Escribir por qué».
    expect(screen.queryByRole('button', { name: 'Escribir por qué' })).toBeNull()
    await llenarConteosReporte()
    expect(screen.queryByRole('button', { name: 'Escribir por qué' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
    expect(await screen.findByText('Escribe por qué no cuadra el inventario')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ir a Cerrar' })).toBeNull()
    const campo = screen.getByLabelText(/¿Por qué no cuadra\?/)
    const scroll = vi.fn()
    campo.scrollIntoView = scroll
    fireEvent.click(screen.getByRole('button', { name: 'Escribir por qué' }))
    expect(scroll).toHaveBeenCalled()
    expect(document.activeElement).toBe(campo)
    fireEvent.change(campo, { target: { value: 'Dos rotas al cargar' } })
    expect(screen.getByText('Listo para cerrar el día')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ir a Cerrar' })).toBeInTheDocument()
    fireEvent.change(campo, { target: { value: '   ' } })
    expect(screen.getByText('Escribe por qué no cuadra el inventario')).toBeInTheDocument()
  })
  it('arrastre no comparable: muestra diferencia del cálculo sin imputar faltante y conserva confirmación', async () => {
    const u = { esperado: 110, fabrica: 108, enRuta: null, cargadasSinSalir: null, localizado: null, diferencia: null, motivos: ['CORTE_HISTORICO','ARRASTRE_ANTERIOR'], detalle: [] }
    const otro = { esperado: 0, fabrica: 0, enRuta: 0, cargadasSinSalir: 0, localizado: 0, diferencia: 0, motivos: [], detalle: [] }
    montarCon({ ...noCuadra, inventarioUbicaciones: { fecha: FECHA, corte: `${FECHA}T23:59:59-05:00`, porProducto: { PACA_AGUA: u, PACA_HIELO: otro, BOTELLON: otro } } })
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    expect(screen.getByTestId('stock-ubicacion-sin-verificar')).toHaveTextContent('Sin verificar')
    expect(screen.getByTestId('stock-diferencia-real')).toHaveTextContent('Diferencia sin verificar')
    expect(screen.getByTestId('cierre-diferencia-calculo')).toHaveTextContent('Agua: Diferencia del cálculo del cierre: −2. No confirma un faltante físico.')
    expect(screen.queryByText('No cuadra',{exact:true})).toBeNull()
    await llenarConteosReporte()
    fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
    const campo = screen.getByLabelText(/Explica la revisión del inventario al corte/)
    fireEvent.change(campo, { target: { value: 'Arrastre por verificar' } })
    fireEvent.click(screen.getByRole('button',{name:'Cerrar Día'}))
    expect(await screen.findByTestId('cierre-confirmacion-inventario')).toHaveTextContent('Agua: Diferencia del cálculo del cierre: −2. No confirma un faltante físico.')
    expect(screen.getByRole('button',{name:'Sí, cerrar y marcar'})).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url,opts])=>url==='/api/cierre'&&opts?.method==='POST')).toBe(false)
  })
  it('#1029: un conteo de hielo ausente conserva su aviso aunque agua esté localizada', async () => {
    const agua = { esperado: 110, fabrica: 108, enRuta: 2, cargadasSinSalir: 0, localizado: 110, diferencia: 0, motivos: [], detalle: [] }
    const otro = { esperado: 0, fabrica: 0, enRuta: 0, cargadasSinSalir: 0, localizado: 0, diferencia: 0, motivos: [], detalle: [] }
    montarCon({ ...noCuadra, produccion: {...noCuadra.produccion, stockFinHielo:null},
      inventarioUbicaciones: { fecha: FECHA, corte: FECHA+'T12:00:00-05:00', porProducto: { PACA_AGUA: agua, PACA_HIELO:otro, BOTELLON:otro } } })
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name:'Agua',level:4 })
    expect(screen.getByText('Falta el conteo final: se completa en Producción')).toBeInTheDocument()
    expect(screen.queryByText('Hay ubicaciones o un corte de inventario sin verificar; no es un faltante comprobado.')).toBeNull()
  })
  it('una diferencia conocida de otro producto retiene el texto habitual de justificación', async () => {
    const agua = { esperado: 110, fabrica: 110, enRuta: 0, cargadasSinSalir: 0, localizado: 110, diferencia: 0, motivos: [], detalle: [] }
    const hielo = { esperado: 0, fabrica: 0, enRuta: 0, cargadasSinSalir: 0, localizado: 0, diferencia: null, motivos: ['ARRASTRE_ANTERIOR'], detalle: [] }
    montarCon({...noCuadra,inventarioUbicaciones:{fecha:FECHA,corte:FECHA+'T12:00:00-05:00',porProducto:{PACA_AGUA:agua,PACA_HIELO:hielo,BOTELLON:{...agua,esperado:0,fabrica:0,localizado:0}}}})
    render(<CierreClient initialFecha={FECHA}/>)
    await screen.findByRole('heading',{name:'Agua',level:4})
    expect(screen.getByLabelText(/¿Por qué no cuadra\?/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Explica la revisión del inventario al corte/)).toBeNull()
  })
  it('una diferencia comprobada y otra incierta conservan sus explicaciones separadas al confirmar',async()=>{
    const agua={esperado:110,fabrica:108,enRuta:0,cargadasSinSalir:0,localizado:108,diferencia:-2,motivos:[],detalle:[]}
    const hielo={esperado:0,fabrica:1,enRuta:0,cargadasSinSalir:0,localizado:1,diferencia:null,motivos:['ARRASTRE_ANTERIOR'],detalle:[]}
    const otro={esperado:0,fabrica:0,enRuta:0,cargadasSinSalir:0,localizado:0,diferencia:0,motivos:[],detalle:[]}
    montarCon({...noCuadra,produccion:{...noCuadra.produccion,stockFinHielo:1},
      inventario:{...noCuadra.inventario,PACA_HIELO:{...calculo,producto:'PACA_HIELO',valor:1,calculado:1}},
      inventarioUbicaciones:{fecha:FECHA,corte:FECHA+'T12:00:00-05:00',porProducto:{PACA_AGUA:agua,PACA_HIELO:hielo,BOTELLON:otro}}})
    render(<CierreClient initialFecha={FECHA}/>)
    await screen.findByRole('heading',{name:'Agua',level:4})
    expect(screen.getByTestId('cierre-diferencia-calculo')).toHaveTextContent('Hielo: Diferencia del cálculo del cierre: +1. No confirma un faltante físico.')
    await llenarConteosReporte()
    fireEvent.click(await screen.findByRole('button',{name:'Conteo de prueba'}))
    fireEvent.change(screen.getByLabelText(/Explica la revisión del inventario al corte/),{target:{value:'Verificar el hielo; revisar agua'}})
    fireEvent.click(screen.getByRole('button',{name:'Cerrar Día'}))
    const confirmacion=await screen.findByTestId('cierre-confirmacion-inventario')
    expect(confirmacion).toHaveTextContent(/Agua.*faltan 2/)
    expect(confirmacion).toHaveTextContent('Hielo: Diferencia del cálculo del cierre: +1. No confirma un faltante físico.')
    expect(fetchMock.mock.calls.some(([url,opts])=>url==='/api/cierre'&&opts?.method==='POST')).toBe(false)
  })
  it('refresco silencioso al regresar el vehículo conserva borradores y el ancla vigente', async () => {
    const agua={esperado:110,fabrica:108,enRuta:2,cargadasSinSalir:0,localizado:110,diferencia:0,motivos:[],detalle:[]}
    const otro={esperado:0,fabrica:0,enRuta:0,cargadasSinSalir:0,localizado:0,diferencia:0,motivos:[],detalle:[]}
    const inicial={stockIniAgua:50,stockIniHielo:0,stockIniBotellon:0}
    montarCon({...noCuadra,produccion:{...noCuadra.produccion,stockIniAgua:60},stockInicialSugerido:inicial,
      inventarioUbicaciones:{fecha:FECHA,corte:FECHA+'T12:00:00-05:00',porProducto:{PACA_AGUA:agua,PACA_HIELO:otro,BOTELLON:otro}}},'INCOMPLETO')
    render(<CierreClient initialFecha={FECHA}/>)
    await screen.findByText('Cuadra por ubicación')
    const tarjetaAntes=screen.getAllByTestId('stock-tarjeta').find(t=>within(t).queryByRole('heading',{name:'Agua',level:4}))!
    expect(within(tarjetaAntes).getByText('Había al empezar').parentElement).toHaveTextContent(/Había al empezar\s*50/)
    expect(within(tarjetaAntes).getByTestId('stock-esperado')).toHaveTextContent('110')
    await llenarConteosReporte('3')
    const observacion=screen.getByTestId('cierre-observacion')
    fireEvent.change(observacion,{target:{value:'Borrador de oficina'}})
    montarCon({...conProduccion,produccion:{...conProduccion.produccion,stockIniAgua:60},stockInicialSugerido:inicial,
      inventario:{PACA_AGUA:{...calculo,valor:110,calculado:110}}})
    await act(async()=>{const refrescar=vi.mocked(usePollingRefetch).mock.calls.at(-1)?.[0];expect(refrescar).toBeTypeOf('function');refrescar?.()})
    await waitFor(()=>expect(screen.queryByTestId('stock-ubicaciones')).toBeNull())
    const tarjetaAgua=screen.getAllByTestId('stock-tarjeta').find(t=>within(t).queryByRole('heading',{name:'Agua',level:4}))!
    expect(within(tarjetaAgua).getByLabelText('Tu conteo final:')).toHaveValue(110)
    expect(within(tarjetaAgua).getByText('Había al empezar').parentElement).toHaveTextContent(/Había al empezar\s*50/)
    expect(within(tarjetaAgua).getByTestId('stock-esperado')).toHaveTextContent('110')
    expect(screen.queryByTestId('cierre-justificacion-inventario-bloque')).toBeNull()
    expect(observacion).toHaveValue('Borrador de oficina')
    expect(screen.getByTestId('conteo-tubularesAgua')).toHaveValue('3')
    expect(fetchMock.mock.calls.some(([url,opts])=>url==='/api/cierre'&&opts?.method==='POST')).toBe(false)
  })
  it('#630: nunca marca inventario cuadrado si las cargas son inciertas', async () => {
    montarCon({ ...conProduccion, inventario: { PACA_AGUA: { ...calculo, incierta: true, valor: 110, calculado: 110 } } })
    render(<CierreClient initialFecha={FECHA} />)
    await screen.findByRole('heading', { name: 'Agua', level: 4 })
    await llenarConteosReporte()
    fireEvent.click(await screen.findByRole('button', { name: 'Conteo de prueba' }))
    expect(screen.queryByText('Inventario de agua, hielo y botellones cuadrado')).toBeNull()
    expect(screen.getByText('Inventario por verificar')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar Día' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Ir a Cerrar' })).toBeNull()
  })

  it('H2: producción de otro día sin verificar no fabrica faltante, ni presenta conciliación de cargas',async()=>{
    montarCon({...conProduccion,stockInicialSugerido:{stockIniAgua:50,stockIniHielo:0,stockIniBotellon:0,incertidumbreProduccion:{PACA_AGUA:'2026-12-22'}}})
    render(<CierreClient initialFecha={FECHA}/>)
    await screen.findByRole('heading',{name:'Agua',level:4})
    expect(screen.getByTestId('stock-sin-evidencia')).toHaveTextContent('Sin verificar')
    expect(screen.getByTestId('cierre-inventario-sin-evidencia')).toHaveTextContent('producción del 2026-12-22')
    expect(screen.getByTestId('cierre-inventario-sin-evidencia')).not.toHaveTextContent('cargas')
    expect(screen.queryByTestId('conciliar-cargas-panel')).toBeNull()
    expect(screen.queryByTestId('cierre-justificacion-inventario-bloque')).toBeNull()
    expect(screen.getByRole('button',{name:'Cerrar Día'})).toBeDisabled()
  })

})
