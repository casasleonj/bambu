import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import EmbarquesClient from '../index'
import { useRealtimeListener } from '@/hooks/use-realtime-listener'
import type { Embarque } from '../types'

vi.mock('next-auth/react', () => ({ useSession: () => ({data:{user:{id:'admin'}}}) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({push: vi.fn(), replace: vi.fn()}) }))
vi.mock('@/hooks/use-shallow-search-params', () => ({ useShallowSearchParams: () => ({get: () => null, set: vi.fn()}) }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('@/hooks/use-realtime-listener', () => ({ useRealtimeListener: vi.fn() }))
vi.mock('@/hooks/use-repartidores-y-rutas', () => ({ useRepartidoresYRutas: () => ({trabajadores:[],rutas:[]}) }))
vi.mock('@/components/confirm-modal', () => ({ useConfirm: () => ({confirm: vi.fn(),modal:null}) }))
vi.mock('@/components/tooltip', () => ({Tooltip: ({children}: {children: React.ReactNode}) => children, InfoBanner: ({children}: {children: React.ReactNode}) => children}))
vi.mock('@/components/date-range-filter', () => ({ DateRangeFilter: ({onDateChange}: {onDateChange:(d:string,h:string)=>void}) => <button onClick={() => onDateChange('2026-12-25','2026-12-25')}>Ayer</button> }))
vi.mock('../../[id]/cerrar/cerrar-client/borrador-cierre', () => ({useCierresPorRevisar:()=>[],leerBorradorCierre:()=>null}))
vi.mock('../nuevo-embarque', () => ({NuevoEmbarqueWizard:()=>null}))
vi.mock('../stats-tab', () => ({StatsTab:()=>null}))
vi.mock('../botellones-en-planta-card', () => ({BotellonesEnPlantaCard:()=>null}))
vi.mock('../command-center', () => ({CommandCenter:({embarques}:{embarques:Embarque[]})=><div data-testid="tarjetas">{embarques.map(e=><span key={e.id}>{e.trabajador.nombre} {e.id}</span>)}</div>}))

const A={id:'a',nombre:'Repartidor A'}, B={id:'b',nombre:'Repartidor B'}, C={id:'c',nombre:'Repartidor histórico'}
const e=(id:string,worker=A)=>({id,trabajador:worker,estado:'ABIERTO',pedidos:[],productos:[]} as unknown as Embarque)
const opciones=[A,B]
const inicial=(embarques:Embarque[],total=embarques.length)=>({embarques,total,repartidoresRango:opciones,trabajadores:[A,B],rutas:[],stockEstimado:null,stockBajo:false})
const json=(body:unknown)=>({ok:true,json:async()=>body}) as Response
const listado=(embarques:Embarque[],total=embarques.length,repartidoresRango=opciones)=>json({success:true,embarques,total,repartidoresRango})
const select=()=>screen.getByRole('combobox',{name:'Filtrar por repartidor'})
function fetchMock(handler:(params:URLSearchParams)=>Promise<Response>|Response) {
  const fn=vi.fn(async (url:string)=>{
    if (url.startsWith('/api/embarques?') && url.includes('resumenFisico=true')) return handler(new URLSearchParams(url.split('?')[1]))
    return json({success:true})
  })
  vi.stubGlobal('fetch',fn)
  return fn
}
afterEach(()=>vi.unstubAllGlobals())

describe('#1347 listado y filtro operativos',()=>{
  it('observa las mutaciones de pedidos, pagos y gastos además de las de embarque',()=>{
    fetchMock(()=>listado([e('a')]))
    render(<EmbarquesClient initialData={inicial([e('a')])}/>)
    expect(useRealtimeListener).toHaveBeenCalledWith(['embarque.*','pedido.*','pago.*','gasto.*'],expect.any(Function))
  })
  it('las opciones históricas corresponden al nuevo día, no al padrón de hoy',async()=>{
    const fn=fetchMock(params=>{
      expect(params.get('desde')).toBe('2026-12-25');expect(params.get('hasta')).toBe('2026-12-25')
      return listado([e('ayer',C)],1,[C])
    })
    render(<EmbarquesClient initialData={inicial([e('hoy')])}/>)
    expect(within(select()).getByRole('option',{name:A.nombre})).toBeVisible()
    fireEvent.click(screen.getByText('Ayer'))
    await waitFor(()=>expect(screen.getByTestId('tarjetas')).toHaveTextContent('Repartidor histórico ayer'))
    expect(within(select()).queryByRole('option',{name:A.nombre})).toBeNull()
    expect(within(select()).getByRole('option',{name:C.nombre})).toBeVisible()
    expect(fn).toHaveBeenCalled()
  })
  it('una respuesta retrasada del primer repartidor no puede reemplazar las tarjetas del segundo',async()=>{
    let resolverA!: (r:Response)=>void
    const deferredA=new Promise<Response>(resolve=>{resolverA=resolve})
    fetchMock(params=>params.get('trabajadorId')==='a'?deferredA:listado([e('solo-b',B)]))
    render(<EmbarquesClient initialData={inicial([e('inicial-a'),e('inicial-b',B)])}/>)
    fireEvent.change(select(),{target:{value:'a'}})
    await waitFor(()=>expect(screen.queryByTestId('tarjetas')).toBeNull())
    fireEvent.change(select(),{target:{value:'b'}})
    await waitFor(()=>expect(screen.getByTestId('tarjetas')).toHaveTextContent('solo-b'))
    await act(async()=>resolverA(listado([e('tardio-a')])))
    expect(screen.getByTestId('tarjetas')).not.toHaveTextContent('tardio-a')
    expect(select()).toHaveValue('b')
  })
  it('muestra total del filtro y permite consultar la página que excede cien filas',async()=>{
    const fn=fetchMock(params=>{expect(params.get('pagina')).toBe('2');expect(params.get('incluirStock')).toBe('true');return listado([e('ultimo')],101)})
    render(<EmbarquesClient initialData={inicial(Array.from({length:100},(_,i)=>e('fila-'+i)),101)}/>)
    expect(screen.getByText('Mostrando 1–100 de 101 embarques')).toBeVisible()
    fireEvent.click(screen.getByRole('button',{name:'Siguiente'}))
    await waitFor(()=>expect(screen.getByText('Mostrando 101–101 de 101 embarques')).toBeVisible())
    expect(screen.getByTestId('tarjetas')).toHaveTextContent('ultimo')
    expect(screen.getByRole('button',{name:'Siguiente'})).toBeDisabled()
    expect(fn.mock.calls.some(([url])=>url.includes('all=true&stock=true'))).toBe(false)
  })
})
