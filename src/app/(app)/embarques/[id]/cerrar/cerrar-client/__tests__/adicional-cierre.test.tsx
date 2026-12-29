import { describe,it,expect,vi,afterEach } from 'vitest'
import { render,screen,fireEvent,waitFor } from '@testing-library/react'
import { useState } from 'react'
import { AdicionalCierre, motivosAdicionales, claveAdicional, preciosAdicionales, cantidadInicialAdicional } from '../adicional-cierre'
import { totalVentaLibre } from '../cierre-logic'
import type { Pedido, VentaLibre } from '../types'
import { CerrarEmbarqueSchema } from '@/lib/validators'
import { toCerrarInput } from '@/modules/embarques/presentation/cierre-http'
const base:VentaLibre={clienteId:'c',clienteNombre:'Tienda QA',negocioId:'n',pedidoOrigenId:'p',cPacaAgua:0,cPacaHielo:0,cBotellonFab:0,cBotellonDom:0,cBolsaAgua:0,cBolsaHielo:0,pagos:[],obs:'',preciosAdicionalEsperados:[]}
const pedido={id:'p',numero:4321,negocioId:'n'} as Pedido
const productos=[{codigo:'PACA_HIELO',nombre:'Paca de hielo'}]
const cotizado={...base,cPacaHielo:1,preciosAdicionalEsperados:[{producto:'PACA_HIELO',precio:4000}],disponibleAdicional:{PACA_HIELO:1}}
function Harness({ inicial }: { inicial?: VentaLibre } = {}){const [venta,setVenta]=useState<VentaLibre|undefined>(inicial)
 const [onCotizar]=useState(()=> (_id:string,k:string,c:Partial<VentaLibre>)=>setVenta(v=>v&&claveAdicional(v)===k?{...v,...c}:v))
 return <AdicionalCierre pedido={pedido} embarqueId="e" venta={venta} productos={productos} originales={{PACA_HIELO:2}} onAgregar={()=>setVenta(base)} onQuitar={()=>setVenta(undefined)} onCambiar={c=>setVenta(v=>v?{...v,...c}:v)} onCotizar={onCotizar}/>}
afterEach(()=>vi.unstubAllGlobals())
describe('C2 adicional sin mutar pedido',()=>{
 it('abre editor, cotiza producto, permite quitar, no hay POST de venta',async()=>{
   const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({libre:true,negocioId:'n',precios:cotizado.preciosAdicionalEsperados,disponible:cotizado.disponibleAdicional}),{status:200}))
   vi.stubGlobal('fetch',fetch)
   render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/El cliente pidió más/}));fireEvent.change(screen.getByLabelText('Producto adicional'),{target:{value:'PACA_HIELO'}})
   await waitFor(()=>expect(screen.getByText('Venta adicional',{exact:true})).toBeInTheDocument())
   expect(fetch).toHaveBeenCalledWith('/api/pedidos/p/extra-ruta/preview',expect.objectContaining({method:'POST',body:JSON.stringify({embarqueId:'e',items:[{producto:'PACA_HIELO',cantidad:1}]})}))
   expect(screen.getByText('Saldo pendiente del adicional')).toBeInTheDocument()
   fireEvent.click(screen.getByRole('button',{name:'Quitar adicional'}));expect(screen.queryByTestId('adicional-cierre-4321')).toBeNull();expect(fetch).toHaveBeenCalledTimes(1)
 })
 it('sin stock no muestra precio ni habilita cobro',async()=>{
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({libre:false,negocioId:'n'}),{status:200})))
   render(<Harness/>);fireEvent.click(screen.getByRole('button',{name:/El cliente pidió más/}));fireEvent.change(screen.getByLabelText('Producto adicional'),{target:{value:'PACA_HIELO'}})
   await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('No hay mercancía libre suficiente.'))
   expect(screen.queryByText('Venta adicional',{exact:true})).toBeNull();expect(screen.queryByRole('button',{name:'Efectivo'})).toBeNull()
 })
 it('preselección de fila conserva el pedido original y muestra 2+1, nunca duplica la venta', async()=>{
   expect(cantidadInicialAdicional('PACA_HIELO')).toEqual({cPacaHielo:1})
   expect(cantidadInicialAdicional('DESCONOCIDO')).toEqual({})
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({libre:true,negocioId:'n',precios:cotizado.preciosAdicionalEsperados,disponible:cotizado.disponibleAdicional}),{status:200})))
   render(<Harness inicial={cotizado}/>)
   expect(screen.getByTestId('adicional-unidades-PACA_HIELO')).toHaveTextContent('2 del pedido + 1 adicional = 3 unidades')
   expect(screen.getByTestId('adicional-libre-PACA_HIELO')).toHaveTextContent('Disponible antes del adicional: 1')
   expect(screen.getByText(/no modifica el pedido ni su factura original/i)).toBeInTheDocument()
 })
 it('borrar adicional no desmonta input enfocado, invalida cotización y preserva cobro al corregir', async()=>{
   vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>new Response(JSON.stringify({libre:true,negocioId:'n',precios:cotizado.preciosAdicionalEsperados,disponible:cotizado.disponibleAdicional}),{status:200})))
   render(<Harness inicial={{...cotizado,pagos:[{metodo:'EFECTIVO',monto:4000}]}}/>)
   const cantidad=screen.getByLabelText('Cantidad adicional PACA_HIELO')
   fireEvent.focus(cantidad)
   fireEvent.change(cantidad,{target:{value:''}})
   expect(cantidad).toBeInTheDocument()
   expect(cantidad).toHaveValue(null)
   expect(screen.queryByTestId('adicional-libre-PACA_HIELO')).toBeNull()
   expect(screen.getByText(/cobro anotado sin unidades adicionales/)).toBeVisible()
   expect(screen.getByRole('button',{name:'Quitar pago EFECTIVO'})).toBeEnabled()
   expect(screen.queryByText('Saldo pendiente del adicional')).toBeNull()
   fireEvent.change(cantidad,{target:{value:'1'}})
   await waitFor(()=>expect(screen.getByTestId('adicional-libre-PACA_HIELO')).toBeInTheDocument())
   expect(screen.getByText('Monto anotado')).toBeInTheDocument()
   expect(screen.getByText('Saldo pendiente del adicional')).toBeInTheDocument()
 })
 it('no afirma cero ni precio verificado cuando falta la clave de disponibilidad',()=>{
   render(<Harness inicial={{...cotizado,disponibleAdicional:{}}}/>)
   expect(screen.queryByTestId('adicional-libre-PACA_HIELO')).toBeNull()
   expect(screen.getByText('Precio por verificar')).toBeVisible()
   expect(screen.queryByText('Saldo pendiente del adicional')).toBeNull()
 })
 it('conserva el monto anotado y advierte sobrepago sin mostrar falso saldo cero',()=>{
   const venta={...cotizado,pagos:[{metodo:'EFECTIVO',monto:8000}]}
   const onCambiar=vi.fn()
   render(<AdicionalCierre pedido={pedido} embarqueId="e" venta={venta} productos={productos} onAgregar={vi.fn()} onCambiar={onCambiar} onCotizar={vi.fn()} onQuitar={vi.fn()}/>)
   expect(screen.getByRole('alert')).toHaveTextContent('El cobro del adicional supera su valor')
   expect(screen.queryByText('Saldo pendiente del adicional')).toBeNull()
   expect(onCambiar).not.toHaveBeenCalled()
 })
 it('gate agregado y precio exacto, no duplicar la carga de distintas ventas',()=>{
   expect(motivosAdicionales([base])).not.toHaveLength(0)
   expect(motivosAdicionales([{...base,pagos:[{metodo:'EFECTIVO',monto:1000}]}])).not.toHaveLength(0)
   expect(motivosAdicionales([{...cotizado,disponibleAdicional:{}}])).not.toHaveLength(0)
   expect(motivosAdicionales([cotizado])).toEqual([])
   expect(motivosAdicionales([cotizado,{...cotizado,preciosAdicionalEsperados:undefined}])).toContain('No hay mercancía libre suficiente para todos los adicionales y ventas libres.')
   expect(totalVentaLibre({...cotizado,cPacaHielo:3,preciosAdicionalEsperados:[{producto:'PACA_HIELO',precio:2.333333}]},{PACA_HIELO:2.333333})).toBe(7)
   expect(preciosAdicionales(cotizado)).toEqual({PACA_HIELO:4000})
 })
 it('adaptador conserva origen, cuenta y cotización; rechaza cotización vacía o negativa',()=>{
   const payload={pedidos:[],productos:[{producto:'PACA_HIELO'}],ventasLibres:[cotizado]}
   const parsed=CerrarEmbarqueSchema.parse(payload)
   expect(toCerrarInput('e',parsed).ventasLibres?.[0]).toMatchObject({clienteId:'c',negocioId:'n',pedidoOrigenId:'p',preciosAdicionalEsperados:cotizado.preciosAdicionalEsperados})
   for(const preciosAdicionalEsperados of [[],[{producto:'PACA_HIELO',precio:-1}]])expect(CerrarEmbarqueSchema.safeParse({...payload,ventasLibres:[{...cotizado,preciosAdicionalEsperados}]}).success).toBe(false)
 })
})
