// @tests #1340: el rol de producción no limita el reparto eventual.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TrabajadorFormModal } from '../trabajador-form-modal'
import type { TrabajadorFormData } from '../types'
import { normalizeTrabajador } from '@/lib/validators'

const base: TrabajadorFormData = {
  nombre: 'Trabajador sintético', rol: 'EMPACADOR', tipoPago: 'COMISION',
  usaMoto: false, capacidadKg: 0, comPacaAgua: 120, comPacaHielo: 110, comBotellon: 100,
  comRepartAgua: 400, comRepartHielo: 450, comRepartBotellon: 500,
  salarioFijo: 10000, frecuenciaPago: null, diasPago: [], pagoFueraDeCaja: false, telefono: '',
}
const abrir = (f: TrabajadorFormData, isEdit: boolean) => render(<TrabajadorFormModal
  open onClose={vi.fn()} onSaved={vi.fn()} isEdit={isEdit}
  editingId={isEdit ? 't1' : null} initialData={f} />)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('#1340 · comisiones reparto y producción', () => {
  for (const isEdit of [false, true]) {
    for (const rol of ['SELLADOR', 'EMPACADOR', 'ENTUBADOR', 'REPARTIDOR']) {
      for (const tipoPago of ['COMISION', 'MIXTO', 'FIJO']) {
        it(`${isEdit ? 'Editar' : 'Crear'} · ${rol} · ${tipoPago} · alternar moto`, () => {
          abrir({ ...base, rol, tipoPago }, isEdit)
          const produccion = rol !== 'REPARTIDOR' && tipoPago !== 'FIJO'
          const reparto = tipoPago !== 'FIJO'
          expect(Boolean(screen.queryByLabelText('Com. paca agua'))).toBe(produccion)
          expect(screen.queryByLabelText('Com. reparto agua')).toBeNull()
          fireEvent.click(screen.getByLabelText('Usa moto'))
          expect(Boolean(screen.queryByLabelText('Com. reparto agua'))).toBe(reparto)
          expect(Boolean(screen.queryByLabelText('Com. paca agua'))).toBe(produccion)
          fireEvent.click(screen.getByLabelText('Usa moto'))
          expect(screen.queryByLabelText('Com. reparto agua')).toBeNull()
          fireEvent.click(screen.getByLabelText('Usa moto'))
          if (reparto) expect(screen.getByLabelText('Com. reparto agua')).toHaveValue(400)
          if (produccion) expect(screen.getByLabelText('Com. paca agua')).toHaveValue(120)
        })
      }
    }
  }
  for (const rol of ['ADMIN', 'CONTADOR']) {
    it(`${rol}: se mantiene fijo y no presenta comisiones`, () => {
      abrir({ ...base, rol: 'EMPACADOR', usaMoto: true, capacidadKg: 500 }, true)
      fireEvent.change(screen.getByLabelText('Rol *'), { target: { value: rol } })
      expect(screen.getByLabelText('Tipo de pago')).toHaveValue('FIJO')
      expect(screen.queryByLabelText('Com. paca agua')).toBeNull()
      expect(screen.queryByLabelText('Com. reparto agua')).toBeNull()
      expect(normalizeTrabajador({ ...base, rol, usaMoto: true })).toMatchObject({ usaMoto:false, tipoPago:'FIJO', comRepartAgua:0 })
    })
  }
  it.each(['ADMIN', 'CONTADOR'])('no muestra reparto al editar %s con datos legados incoherentes', (rol) => {
    abrir({ ...base, rol, usaMoto: true, capacidadKg:500, tipoPago:'COMISION' }, true)
    expect(screen.queryByLabelText('Com. reparto agua')).toBeNull()
  })
  it('aclara el significado de cero sin reemplazar el valor que será guardado', () => {
    abrir({ ...base, usaMoto:true, capacidadKg:500, comRepartAgua:0 }, true)
    expect(screen.getByLabelText('Com. reparto agua')).toHaveValue(0)
    expect(screen.getByText(/Un 0 usa la tarifa predeterminada/)).toBeInTheDocument()
  })
  it('aclara cero devuelto como Decimal serializado al editar', () => {
    abrir({ ...base, usaMoto: true, capacidadKg:500, comRepartHielo: '0' as unknown as number }, true)
    expect(screen.getByText(/Un 0 usa la tarifa predeterminada/)).toBeInTheDocument()
  })
  it.each(['EMPACADOR', 'ENTUBADOR'])('guarda ambas tarifas para %s al editar, sin confundir montos', async (rol) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok:true, status:200, json:async()=>({success:true}) })
    vi.stubGlobal('fetch', fetchMock)
    abrir({ ...base, rol }, true)
    fireEvent.click(screen.getByLabelText('Usa moto'))
    fireEvent.change(screen.getByLabelText('Com. reparto agua'), {target:{value:'425'}})
    fireEvent.click(screen.getByRole('button', {name:/guardar/i}))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ rol, usaMoto:true, comPacaAgua:120, comRepartAgua:425, comRepartHielo:450, comRepartBotellon:500 })
  })
})
