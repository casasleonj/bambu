import { useState } from 'react'
import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { CantidadEditable } from '../cantidad-editable'

function Harness({ inicial = 0 }: { inicial?:number }) {
  const [cantidad,setCantidad]=useState(inicial)
  return <><CantidadEditable aria-label="Cantidad" value={cantidad} min={0} max={10}
    onCantidad={v=>setCantidad(Math.max(0,Math.min(10,v)))}/><output data-testid="operativo">{cantidad}</output></>
}
describe('CantidadEditable',()=>{
  it('muestra cero inicial, conserva vacío editable y normaliza 03 a 3',()=>{
    render(<Harness/>)
    const campo=screen.getByLabelText('Cantidad')
    expect(campo).toHaveValue(0)
    fireEvent.focus(campo)
    fireEvent.change(campo,{target:{value:''}})
    expect(campo).toHaveValue(null)
    expect(screen.getByTestId('operativo')).toHaveTextContent('0')
    fireEvent.change(campo,{target:{value:'03'}})
    expect(campo).toHaveValue(3)
    expect((campo as HTMLInputElement).value).toBe('3')
    expect(screen.getByTestId('operativo')).toHaveTextContent('3')
  })
  it('borrar un valor no deja cantidad anterior confirmable; al blur vuelve cero',()=>{
    render(<Harness inicial={5}/>)
    const campo=screen.getByLabelText('Cantidad')
    fireEvent.focus(campo)
    fireEvent.change(campo,{target:{value:''}})
    expect(campo).toHaveValue(null)
    expect(screen.getByTestId('operativo')).toHaveTextContent('0')
    fireEvent.blur(campo)
    expect(campo).toHaveValue(0)
    fireEvent.change(campo,{target:{value:'11'}})
    expect(campo).toHaveValue(10)
  })
})
