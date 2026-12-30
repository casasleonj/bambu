import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { AdminUserFormModal } from '../admin-user-form-modal'
import type { AdminUser, CatalogoVinculo } from '../types'

vi.mock('@/hooks/use-puede-modificar-precios', () => ({ usePuedeModificarPrecios: () => false }))
const user: AdminUser = { id:'u1', nombre:'Demo', apellido:'Prueba', username:'demo', rol:'REPARTIDOR', activo:true, createdAt:'2026-12-26' }
const catalogo: CatalogoVinculo = { estado: 'listo', datos: [
  {id:'t1',nombre:'David Demo',rol:'REPARTIDOR',activo:true,usaMoto:true,capacidadKg:500,userId:null},
  {id:'t2',nombre:'Ocupado Demo',rol:'REPARTIDOR',activo:true,usaMoto:true,capacidadKg:500,userId:'u2'},
  {id:'t3',nombre:'Sin moto Demo',rol:'SELLADOR',activo:true,usaMoto:false,capacidadKg:0,userId:null},
  {id:'t5',nombre:'Capacidad inválida Demo',rol:'SELLADOR',activo:true,usaMoto:true,capacidadKg:0,userId:null},
  {id:'t4',nombre:'Inactivo Demo',rol:'REPARTIDOR',activo:false,usaMoto:true,capacidadKg:500,userId:null},
] }
function abrir(u: AdminUser | null = user) {
  const onSaved=vi.fn(), onActualizarCatalogo=vi.fn();const props={onClose:vi.fn(),onSaved,otrosAutorizadores:1,catalogoVinculo:catalogo,onActualizarCatalogo}
  const {rerender}=render(<AdminUserFormModal open={false} user={null} {...props}/>);rerender(<AdminUserFormModal open user={u} {...props}/>);return {onSaved,onActualizarCatalogo}
}
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('#1358 edición y alta de usuario',()=>{
  it('advierte solo reparto sin vínculo y filtra trabajadores inactivos, ocupados y sin moto',()=>{
    abrir();expect(screen.getByText('Sin vínculo: no podrá acceder a Mi Ruta.')).toBeInTheDocument()
    expect(screen.getByRole('option',{name:'David Demo · Repartidor'})).toBeInTheDocument()
    for (const n of [/Ocupado Demo/,/Sin moto Demo/,/Inactivo Demo/,/Capacidad inválida Demo/]) expect(screen.queryByRole('option',{name:n})).toBeNull()
    fireEvent.change(screen.getByLabelText('Rol'),{target:{value:'SELLADOR'}})
    expect(screen.queryByText('Sin vínculo: no podrá acceder a Mi Ruta.')).toBeNull()
    expect(screen.getByRole('option',{name:'Sin moto Demo · Sellador'})).toBeInTheDocument()
    expect(screen.getByLabelText('Trabajador vinculado')).toBeDisabled()
    expect(screen.getByText(/Guarda primero el estado y rol/)).toBeInTheDocument()
  })
  it('al seleccionar se quita aviso y guarda el id sin cambiar contraseña, rol ni otro dato',async()=>{
    const f=vi.fn().mockResolvedValue(new Response('{}',{status:200}));vi.stubGlobal('fetch',f);const {onSaved}=abrir()
    fireEvent.change(screen.getByLabelText('Trabajador vinculado'),{target:{value:'t1'}})
    expect(screen.queryByText('Sin vínculo: no podrá acceder a Mi Ruta.')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Guardar'}));await waitFor(()=>expect(onSaved).toHaveBeenCalled())
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({trabajadorId:'t1'})
  })
  it('conflicto refresca opciones y limpia selección, conserva nombre y no cierra formulario',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({error:{code:'TRABAJADOR_OCUPADO',message:'Ocupado por otra cuenta'}}),{status:409})))
    const {onSaved,onActualizarCatalogo}=abrir();fireEvent.change(screen.getByLabelText('Nombre *'),{target:{value:'Nuevo Demo'}})
    fireEvent.change(screen.getByLabelText('Trabajador vinculado'),{target:{value:'t1'}});fireEvent.click(screen.getByRole('button',{name:'Guardar'}))
    await waitFor(()=>expect(onActualizarCatalogo).toHaveBeenCalled())
    expect(screen.getByText('Ocupado por otra cuenta')).toBeInTheDocument();expect(screen.getByLabelText('Nombre *')).toHaveValue('Nuevo Demo')
    expect(screen.getByLabelText('Trabajador vinculado')).toHaveValue('');expect(onSaved).not.toHaveBeenCalled()
  })
  it('alta de una cuenta permite elegir trabajador en la misma petición',async()=>{
    const f=vi.fn().mockResolvedValue(new Response('{}',{status:201}));vi.stubGlobal('fetch',f);const {onSaved}=abrir(null)
    fireEvent.change(screen.getByLabelText('Nombre *'),{target:{value:'Demo nuevo'}})
    fireEvent.change(screen.getByLabelText('Usuario (login) *'),{target:{value:'demo-nuevo'}})
    fireEvent.change(screen.getByLabelText('Rol'),{target:{value:'REPARTIDOR'}})
    fireEvent.change(screen.getByLabelText('Trabajador vinculado'),{target:{value:'t1'}})
    const password=document.getElementById('user-password')!;fireEvent.change(password,{target:{value:'qa-demo123'}})
    fireEvent.click(screen.getByRole('button',{name:'Crear Usuario'}));await waitFor(()=>expect(onSaved).toHaveBeenCalled())
    expect(f.mock.calls[0][0]).toBe('/api/users');expect(JSON.parse(f.mock.calls[0][1].body)).toMatchObject({username:'demo-nuevo',rol:'REPARTIDOR',trabajadorId:'t1'})
  })
  it('vínculo existente se muestra, no se permite reasignar',()=>{
    abrir({...user,trabajador:{id:'t1',nombre:'David Demo',rol:'REPARTIDOR',activo:true,usaMoto:true,capacidadKg:500}})
    expect(screen.getByText('Este vínculo no se puede cambiar desde aquí.')).toBeInTheDocument()
    expect(screen.queryByRole('combobox',{name:'Trabajador vinculado'})).toBeNull()
  })
  it('cuenta inactiva no permite seleccionar un trabajador',()=>{
    abrir({...user,activo:false});expect(screen.getByLabelText('Trabajador vinculado')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Usuario activo'));expect(screen.getByLabelText('Trabajador vinculado')).toBeDisabled()
    expect(screen.getByText(/Guarda primero el estado y rol/)).toBeInTheDocument()
  })
})
