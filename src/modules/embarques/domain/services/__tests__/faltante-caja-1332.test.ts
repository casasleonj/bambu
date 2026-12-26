import { describe, expect, it, vi } from 'vitest'
import { CrearDeudaFaltanteCajaService } from '../crear-deuda-faltante-caja.service'
import { CierreEmbarqueService } from '../cierre-embarque.service'
import { calcularCajaFinal } from '../../../application/use-cases/cerrar-embarque-caja.helper'

const servicio = new CrearDeudaFaltanteCajaService()
function cliente() {
  return { embarque: { findUnique: vi.fn().mockResolvedValue({ numero: 8 }) }, responsibilityCase: { create: vi.fn().mockResolvedValue({ id:'caso' }) } }
}
describe('#1332 faltante exacto del cierre, no cargo automático', () => {
  it.each([1, 100, 4999, 5000, 20000])('faltante $%s sin explicación abre caso exacto', async monto => {
    const c=cliente()
    expect(await servicio.execute(c,'trabajador','embarque',-monto,'  ')).toEqual({id:'caso',monto})
    expect(c.responsibilityCase.create).toHaveBeenCalledOnce()
    expect(c.responsibilityCase.create).toHaveBeenCalledWith({data:expect.objectContaining({embarqueId:'embarque',trabajadorId:'trabajador',tipo:'FALTANTE_CAJA',montoEstimado:monto})})
  })
  it.each([0, -0.99, 100, 20000])('no crea caso de faltante para diferencia %s', async diferencia => {
    const c=cliente()
    expect(await servicio.execute(c,'trabajador','embarque',diferencia,undefined)).toBeUndefined()
    expect(c.responsibilityCase.create).not.toHaveBeenCalled()
  })
  it('justificado conserva conducta actual',async()=>{
    const c=cliente()
    expect(await servicio.execute(c,'trabajador','embarque',-20000,'Pago peaje')).toBeUndefined()
    expect(c.responsibilityCase.create).not.toHaveBeenCalled()
  })
  it('no inventa descuadre por residuo binario de pagos monetarios',()=>{
    const r=calcularCajaFinal(new CierreEmbarqueService(),0,[{metodo:'EFECTIVO',monto:1000.10},{metodo:'EFECTIVO',monto:.20}],0,1000.30)
    expect(r.sobranteFaltante).toBe(0)
  })
  it('resta gastos con precisión y conserva diferencias fraccionarias reales',()=>{
    const r=calcularCajaFinal(new CierreEmbarqueService(),20000,[{metodo:'EFECTIVO',monto:105000.1}],5000.2,119998.91)
    expect(r.efectivoReal).toBe(119999.9)
    expect(r.sobranteFaltante).toBe(-.99)
  })
})
