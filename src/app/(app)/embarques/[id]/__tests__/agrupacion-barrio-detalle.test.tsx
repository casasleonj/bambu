import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { EmbarqueClient } from '../embarque-client'
import type { EmbarqueDetalle, PedidoResumen } from '../types'

const estado = vi.hoisted(() => ({ onEmbarque: null as null | ((e: { id: string }) => void) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/hooks/use-realtime-listener', () => ({
  useRealtimeListener: (eventos: string[], fn: (e: { id: string }) => void) => { if (eventos.includes('embarque.updated')) estado.onEmbarque = fn },
}))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-ahora', () => ({ useAhora: () => new Date('2026-12-28T15:00:00Z') }))
vi.mock('@/components/cliente-historial-modal', () => ({ ClienteHistorialModal: () => null }))
vi.mock('@/components/comando-ruta-pendiente-panel', () => ({ ComandoRutaPendientePanel: () => null }))
vi.mock('../../embarques-client/embarque-form-modal', () => ({ EmbarqueFormModal: () => null }))
vi.mock('../../embarques-client/resumen-carga-fisica', () => ({ ResumenCargaFisica: () => null }))
vi.mock('../mission-detail/estado-operativo', () => ({ EstadoOperativo: () => null }))
vi.mock('../mission-detail/historial-casos', () => ({ HistorialCasos: () => null }))
vi.mock('../mission-detail/recarga-modal', () => ({ RecargaModal: () => null }))
vi.mock('../mission-detail/sustitucion-form-modal', () => ({ puedeRegistrarSustitucion: () => false }))
vi.mock('../ledger-client/ledger-tab', () => ({ LedgerTab: () => null }))

const sanJose = {clave:'b:sj', etiqueta:'San José'}, norte = {clave:'b:n', etiqueta:'Norte'}
const pedido = (numero: number, barrio = sanJose, fecha = '2026-12-28T12:00:00Z'): PedidoResumen => ({
  id: `p${numero}`, numero, estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', estadoPago: 'PENDIENTE', origen: 'PEDIDO',
  total: 23000, totalPagado: 0, saldo: 23000, recogerBotellon: false,
  cPacaAguaPed: 10, cPacaHieloPed: 0, cBotellonFabPed: 0, cBotellonDomPed: 0, cBolsaAguaPed: 0, cBolsaHieloPed: 0,
  items: [{producto:'PACA_AGUA', cantPedido:10,cantEntrega:0}], grupoBarrio: barrio, barrioTexto: barrio.etiqueta,
  createdAt: fecha, linkUbicacionEfectivo: 'https://maps.google.com/?q=10,-73', clienteId: `c${numero}`, nombreCli: `Cliente ${numero}`, direccionTexto: 'Dirección sintética',
  cliente: { id: `c${numero}`, nombre: `Cliente ${numero}`, barrio: barrio.etiqueta, telefono: null },
})
const fila = (pedidos: PedidoResumen[]): EmbarqueDetalle => ({
  id:'e1', numero:99,numeroDia:1,numeroViajeDia:1,jornadaDespacho:'2026-12-28T05:00:00Z',fecha:'2026-12-28T05:00:00Z',horaSalida:null,horaLlegada:null,
  estado:'EN_RUTA',tipoMoto:null,baseDinero:0,dineroEntregado:0,obs:null,
  trabajador:{id:'t1',nombre:'Repartidor de prueba',capacidadKg:500},pedidos,productos:[{producto:'PACA_AGUA',cargadas:50}],
})

const grupos = (vista: 'desktop'|'mobile') => screen.getAllByTestId(`grupo-barrio-pedidos-${vista}`)
const links = (grupo: HTMLElement) => within(grupo).getAllByRole('link',{name:'Ver pedido'}).map(a=>a.getAttribute('href'))

beforeEach(() => { estado.onEmbarque = null })
describe('Detalle de embarque: agrupación visible en PC y móvil', () => {
  it('mantiene una tarjeta/fila por pedido, cuenta grupo, orden FIFO y actualiza grupo con refresco', async () => {
    const inicial = fila([
      pedido(3, sanJose, '2026-12-28T13:00:00Z'), pedido(1,norte,'2026-12-28T11:00:00Z'),
      {...pedido(2,sanJose,'2026-12-28T12:00:00Z'),entregaNoAntesDe:'10:30',fechaEntrega:'2026-12-28T15:30:00Z'},
    ])
    const actual = fila([pedido(1,sanJose,'2026-12-28T11:00:00Z'),pedido(2,sanJose,'2026-12-28T12:00:00Z'),pedido(3,sanJose,'2026-12-28T13:00:00Z')])
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ok:true, json:async()=>url.includes('/api/config') ? {MAX_UNIDADES_EMBARQUE:86} : {success:true,embarque:actual}})))
    render(<EmbarqueClient embarque={inicial} trabajadores={[]} rutas={[]} userRole="ADMIN" userId="admin"/>)
    for (const vista of ['desktop','mobile'] as const) {
      const [n, sj] = grupos(vista)
      expect(within(n).getByText('Norte · 1 pedido')).toBeTruthy()
      expect(within(sj).getByText('San José · 2 pedidos')).toBeTruthy()
      expect(links(n)).toEqual(['/pedidos?openPedido=p1'])
      expect(links(sj)).toEqual(['/pedidos?openPedido=p2','/pedidos?openPedido=p3'])
      expect(within(sj).getByText('Hora acordada: 10:30')).toBeTruthy()
      expect(within(sj).getAllByRole('link',{name:'📍 Ver ubicación en Maps'})).toHaveLength(2)
      expect(within(sj).getAllByRole('button',{name:'Quitar'})).toHaveLength(2)
    }
    expect(estado.onEmbarque).not.toBeNull()
    await act(async()=>estado.onEmbarque?.({id:'e1'}))
    await waitFor(()=>expect(grupos('desktop')).toHaveLength(1))
    for (const vista of ['desktop','mobile'] as const) {
      const [sj] = grupos(vista)
      expect(within(sj).getByText('San José · 3 pedidos')).toBeTruthy()
      expect(links(sj)).toEqual(['/pedidos?openPedido=p1','/pedidos?openPedido=p2','/pedidos?openPedido=p3'])
    }
  })
})
