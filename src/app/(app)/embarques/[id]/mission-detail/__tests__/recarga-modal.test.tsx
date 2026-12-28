import { describe,it,expect,vi,beforeEach } from 'vitest'
import { render,screen,fireEvent,waitFor } from '@testing-library/react'
vi.mock('@/lib/db/comando-ruta',async()=>await import('@/lib/db/__tests__/comando-ruta-mock'))
import { limpiarPruebasRuta } from '@/lib/db/__tests__/comando-ruta-mock'
import { emptyStock } from '@/lib/embarque-capacidad'
import { RecargaModal } from '../recarga-modal'
vi.mock('sonner',()=>({toast:{success:vi.fn()}}))
beforeEach(()=>limpiarPruebasRuta())
describe('recarga incierta #452',()=>{
 it('5xx congela cantidades; salida, recarga y misma referencia/body al verificar',async()=>{
  const f=vi.fn().mockResolvedValueOnce({ok:false,status:500,json:async()=>({success:false})}).mockResolvedValue({ok:true,status:200,json:async()=>({success:true})})
  vi.stubGlobal('fetch',f)
  const onClose=vi.fn(),onDone=vi.fn()
  const a=render(<RecargaModal userId="admin" embarqueId="e1" onClose={onClose} onDone={onDone}/>)
  fireEvent.change(screen.getByLabelText('Pacas de agua'),{target:{value:'3'}})
  fireEvent.click(screen.getByRole('checkbox'))
  const guardar=screen.getByRole('button',{name:'Registrar recarga'})
  await waitFor(()=>expect(guardar).not.toBeDisabled())
  fireEvent.click(guardar)
  await waitFor(()=>expect(screen.getByRole('button',{name:'Verificar la misma recarga'})).toBeTruthy())
  expect(screen.getByLabelText('Pacas de agua')).toBeDisabled()
  const body=f.mock.calls[0][1].body
  fireEvent.click(screen.getByRole('button',{name:/Salir y verificar después/}))
  expect(onClose).toHaveBeenCalled();a.unmount()
  const b=render(<RecargaModal userId="otro" embarqueId="e1" onClose={onClose} onDone={onDone}/>)
  await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Otra sesión'))
  expect(screen.getByRole('button',{name:'Registrar recarga'})).toBeDisabled();b.unmount()
  render(<RecargaModal userId="admin" embarqueId="e1" onClose={onClose} onDone={onDone}/>)
  await waitFor(()=>expect(screen.getByRole('button',{name:'Verificar la misma recarga'})).not.toBeDisabled())
  fireEvent.click(screen.getByRole('button',{name:'Verificar la misma recarga'}))
  await waitFor(()=>expect(onDone).toHaveBeenCalled())
  expect(f.mock.calls[1][1].body).toBe(body)
 })
 it('la cantidad sugerida no autoriza nada sin confirmar físicamente y explicar la carga omitida', async () => {
  const f=vi.fn().mockResolvedValue({ok:true,status:201,json:async()=>({success:true})})
  vi.stubGlobal('fetch',f)
  const onDone=vi.fn()
  render(<RecargaModal userId="admin" embarqueId="e1" propuestaCarga={{...emptyStock(),PACA_AGUA:10}} onClose={vi.fn()} onDone={onDone}/>)
  expect(screen.getByLabelText('Pacas de agua')).toHaveValue(10)
  fireEvent.click(screen.getByRole('checkbox'))
  const guardar=screen.getByRole('button',{name:'Registrar recarga'})
  expect(guardar).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Motivo de la omisión'),{target:{value:'Se cargó pero faltó registrar'}})
  expect(guardar).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox'))
  await waitFor(()=>expect(guardar).not.toBeDisabled())
  fireEvent.click(guardar)
  await waitFor(()=>expect(onDone).toHaveBeenCalled())
  expect(JSON.parse(f.mock.calls[0][1].body)).toMatchObject({
   mercanciaCargada:true,tipoRegistro:'CARGA_OMITIDA',motivoRegistro:'Se cargó pero faltó registrar',
   carga:[{producto:'PACA_AGUA',cantidad:10}],
  })
 })

})
