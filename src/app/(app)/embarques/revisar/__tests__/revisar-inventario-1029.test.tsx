// @tests #1029 HU-03-B — en «Casos por revisar», un caso de inventario del cierre se puede corregir al revisarlo
// (maqueta 8e) y un administrador corrige un ajuste ya hecho con una línea nueva (maqueta 8g).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
import { CasosPorRevisarClient } from '../casos-por-revisar-client'

const caso = {
  id: 'c1', tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Inventario de agua del 2026-12-22: faltan 2. Justificación: x',
  montoEstimado: null, createdAt: '2026-12-22T23:00:00.000Z', trabajador: { id: 't1', nombre: 'Pedro' }, embarque: null,
  etiqueta: 'FALTANTE_INVENTARIO', puedeDescontar: false, corrigeInventario: true,
}
const grupo = {
  casoId: 'c9', descripcion: 'Inventario de agua del 2026-12-21: faltan 2.', trabajador: 'Pedro', total: 2,
  ajustes: [{ id: 'a1', cantidad: 2, motivo: 'Detrás del cuarto frío', dia: '2026-12-22T05:00:00.000Z', correccion: false }],
}
const datos = (o = {}) => ({ casos: [caso], resumen: [], diasResumen: 30, autorizadores: [], ajustesInventario: [grupo], puedeCorregirAjuste: true, ...o })

let llamadas: { url: string; body: unknown }[] = []
beforeEach(() => {
  llamadas = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      llamadas.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ success: true, ajuste: { id: 'n', dia: '2026-12-23T05:00:00.000Z' } }), { status: 201 })
    }
    return new Response(JSON.stringify(datos()), { status: 200 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('#1029 HU-03-B revisar un caso de inventario', () => {
  it('«El conteo estaba mal»: faltan 2 con motivo → ajuste −2 al caso', async () => {
    render(<CasosPorRevisarClient />)
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar revisado' }))
    fireEvent.click(screen.getByLabelText('El conteo estaba mal: corregir el inventario'))
    const boton = screen.getByRole('button', { name: 'Corregir y marcar revisado' })
    expect(boton).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Cuántas'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Motivo *'), { target: { value: 'Se contaron mal' } })
    fireEvent.click(boton)
    await waitFor(() => expect(llamadas).toHaveLength(1))
    expect(llamadas[0]).toEqual({ url: '/api/inventario/ajustes', body: { casoId: 'c1', cantidad: -2, motivo: 'Se contaron mal' } })
  })

  it('«Faltaban de verdad» sigue marcando revisado sin ajuste', async () => {
    render(<CasosPorRevisarClient />)
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar revisado' }))
    const dialogo = screen.getByRole('dialog')
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Marcar revisado' }))
    await waitFor(() => expect(llamadas).toHaveLength(1))
    expect(llamadas[0].url).toBe('/api/responsabilidades/c1/resolver')
  })

  it('diferencia por verificar no se cuenta ni se presenta como faltante y no ofrece descuento',async()=>{
    const incierto={...caso,etiqueta:'INVENTARIO_POR_VERIFICAR',descripcion:'Inventario de agua del 2026-12-22: diferencia del cálculo del cierre −2. No confirma un faltante físico.'}
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(datos({casos:[incierto],resumen:[{trabajadorId:'t1',nombre:'Pedro',total:1,sobrantes:0,faltantes:0,porVerificar:1}],ajustesInventario:[]})),{status:200})))
    render(<CasosPorRevisarClient/>)
    const fila=await screen.findByTestId('caso-por-revisar')
    expect(within(fila).getByText('Inventario por verificar',{exact:true})).toBeVisible()
    expect(within(fila).queryByRole('button',{name:/Descontar/})).toBeNull()
    expect(screen.getByText(/1 por verificar/)).toBeVisible()
    fireEvent.click(within(fila).getByRole('button',{name:'Marcar revisado'}))
    expect(screen.getByLabelText('Solo marcar revisado, sin ajuste')).toBeChecked()
    expect(screen.getByLabelText('Confirmé un error de conteo: corregir el inventario')).toBeInTheDocument()
    expect(screen.queryByText('Faltaban de verdad: solo marcar revisado')).toBeNull()
    expect(llamadas).toHaveLength(0)
  })

  it('un administrador corrige el ajuste: «Sobran 3» → línea +3 que corrige la anterior', async () => {
    render(<CasosPorRevisarClient />)
    const seccion = await screen.findByTestId('ajustes-inventario')
    expect(seccion).toHaveTextContent('+2')
    fireEvent.click(within(seccion).getByRole('button', { name: 'Corregir el ajuste' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sobran' }))
    fireEvent.change(screen.getByLabelText('Cuántas'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Motivo *'), { target: { value: 'Eran 5, no 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Agregar corrección' }))
    await waitFor(() => expect(llamadas).toHaveLength(1))
    expect(llamadas[0].body).toEqual({ casoId: 'c9', cantidad: 3, motivo: 'Eran 5, no 2', corrigeAId: 'a1' })
  })

  it('sin permiso de administrador no aparece «Corregir el ajuste»', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(datos({ puedeCorregirAjuste: false })), { status: 200 })))
    render(<CasosPorRevisarClient />)
    const seccion = await screen.findByTestId('ajustes-inventario')
    expect(within(seccion).queryByRole('button', { name: 'Corregir el ajuste' })).toBeNull()
  })
})
