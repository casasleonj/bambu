import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { VincularUsuarioModal } from '../vincular-usuario-modal'
import { TrabajadorCard } from '../trabajador-card'
import type { Trabajador } from '../types'
const t: Trabajador={id:'t1',nombre:'David Demo',rol:'REPARTIDOR',tipoPago:'COMISION',activo:true,usaMoto:true,capacidadKg:500,comPacaAgua:0,comPacaHielo:0,comBotellon:0,comRepartAgua:400,comRepartHielo:400,comRepartBotellon:400,salarioFijo:0,deudaReposAgua:0,deudaReposHielo:0,createdAt:'2026-12-26',userId:null}
const users={users:[{id:'u1',nombre:'David',apellido:'Demo',username:'demo',rol:'REPARTIDOR',activo:true,trabajador:null},{id:'u2',username:'ocupado',rol:'REPARTIDOR',activo:true,trabajador:{id:'t2'}},{id:'u3',username:'inactivo',rol:'REPARTIDOR',activo:false},{id:'u4',username:'system@bambu.local',rol:'ADMIN',activo:true}]}
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('#1358 vincular desde Trabajadores',()=>{
  it('CTA solo administrador con trabajador libre activo; si vinculado se muestra usuario sin acción',()=>{
    const onVincularUsuario=vi.fn(),props={onEdit:vi.fn(),onDelete:vi.fn(),onVincularUsuario};const {rerender}=render(<TrabajadorCard trabajador={t} {...props}/>)
    fireEvent.click(screen.getByRole('button',{name:'Vincular'}));expect(onVincularUsuario).toHaveBeenCalledWith(t)
    rerender(<TrabajadorCard trabajador={{...t,userId:'u1',user:{username:'demo'}}} {...props}/>);expect(screen.getByText('demo')).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Vincular'})).toBeNull()
    rerender(<TrabajadorCard trabajador={t} soloLectura {...props}/>);expect(screen.queryByTestId('trabajador-vinculo-usuario')).toBeNull()
    rerender(<TrabajadorCard trabajador={{...t,activo:false}} {...props}/>);expect(screen.queryByRole('button',{name:'Vincular'})).toBeNull()
  })
  it('sin capacidad válida no ofrece cuenta de reparto',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify(users),{status:200})))
    render(<VincularUsuarioModal trabajador={{...t,capacidadKg:0}} onSaved={vi.fn()} onClose={vi.fn()}/>)
    await screen.findByText('No hay usuarios disponibles para vincular.')
    expect(screen.queryByRole('option',{name:'demo · Repartidor'})).toBeNull()
  })
  it('selector exige cuenta disponible y envía id al mismo contrato',async()=>{
    const f=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(users),{status:200})).mockResolvedValueOnce(new Response('{}',{status:200}));vi.stubGlobal('fetch',f)
    const onSaved=vi.fn(),onClose=vi.fn();render(<VincularUsuarioModal trabajador={t} onSaved={onSaved} onClose={onClose}/>)
    expect(screen.getByRole('button',{name:'Vincular'})).toBeDisabled();await screen.findByRole('option',{name:'demo · Repartidor'})
    expect(screen.queryByRole('option',{name:/ocupado|inactivo|system@/})).toBeNull()
    fireEvent.change(screen.getByLabelText('Usuario existente'),{target:{value:'u1'}});fireEvent.click(screen.getByRole('button',{name:'Vincular'}))
    await waitFor(()=>expect(onSaved).toHaveBeenCalled());expect(f.mock.calls[1][0]).toBe('/api/trabajadores/t1/vincular-usuario');expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({usuarioId:'u1'});expect(onClose).toHaveBeenCalled()
  })
  it('conflicto conserva modal visible y actualiza opciones sin seleccionar otro usuario',async()=>{
    const f=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(users),{status:200})).mockResolvedValueOnce(new Response(JSON.stringify({error:{code:'USUARIO_OCUPADO',message:'Cuenta ocupada'}}),{status:409})).mockResolvedValueOnce(new Response(JSON.stringify({users:[]}),{status:200}));vi.stubGlobal('fetch',f)
    const onClose=vi.fn();render(<VincularUsuarioModal trabajador={t} onSaved={vi.fn()} onClose={onClose}/>)
    await screen.findByRole('option',{name:'demo · Repartidor'});fireEvent.change(screen.getByLabelText('Usuario existente'),{target:{value:'u1'}});fireEvent.click(screen.getByRole('button',{name:'Vincular'}))
    await screen.findByRole('alert');await waitFor(()=>expect(f).toHaveBeenCalledTimes(3));expect(screen.getByLabelText('Usuario existente')).toHaveValue('');expect(onClose).not.toHaveBeenCalled()
  })
})
