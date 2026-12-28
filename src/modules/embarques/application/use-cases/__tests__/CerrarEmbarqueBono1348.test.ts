import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CerrarEmbarqueInput } from '../../dto'

const mocks = vi.hoisted(() => ({
  prepararCobro: vi.fn(),
  replay: vi.fn(),
  verificarReplay: vi.fn(),
  bloqueo: vi.fn(),
}))
vi.mock('@/lib/locks', () => ({ acquireAdvisoryLockTx: mocks.bloqueo }))
vi.mock('../cerrar-embarque-caja.helper', () => ({ prepararCobroCierre: mocks.prepararCobro, reunirCajaCierre: vi.fn() }))
vi.mock('../../../domain/services/cierre-dedup.service', () => ({
  CierreDedupService: class {
    esReplay(estado: {isCerrado:boolean}, anterior?:string, actual?:string) { return estado.isCerrado && actual && anterior===actual }
    buildResult() { return mocks.replay() }
  },
}))
vi.mock('../../../domain/services/adicionales-cierre.service', () => ({
  validarAdicionalesCierre: vi.fn(), huellaAdicionalCierre: vi.fn(), verificarReplayAdicional: mocks.verificarReplay,
}))

import { CerrarEmbarqueUseCase } from '../CerrarEmbarqueUseCase'
import { EstadoEmbarque } from '../../../domain/value-objects/EstadoEmbarque'
import { mapCierreError } from '../../../presentation/cierre-http'

const bono = { metodo:'BONO', monto:2300 }
const efectivo = { metodo:'EFECTIVO', monto:2300 }

function uc(cerrado=false) {
  return new CerrarEmbarqueUseCase(
    { findById: async () => ({ estado: new EstadoEmbarque(cerrado ? 'CERRADO' : 'EN_RUTA'), offlineId: cerrado ? 'ref' : undefined, trabajadorId: 't1' }) } as never,
    {} as never, {} as never,
    {executeWithLock:async(_tipo:unknown,_id:unknown,fn:(tx:unknown)=>Promise<unknown>) => fn({})} as never,
    'admin-sintetico','ADMIN',
  )
}
const base = ():CerrarEmbarqueInput => ({
  id:'e1', pedidos:[{pedidoId:'p1',entregado:'COMPLETO',productosEntregados:{cPacaAguaEnt:1,cPacaHieloEnt:0,cBotellonDomEnt:0,cBotellonFabEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0},pagos:[efectivo]}],
  ventasLibres:[],productosRetorno:[{producto:'PACA_AGUA',devueltas:0,cambios:0,rotas:0}],dineroEntregado:2300,offlineId:'ref',
})
beforeEach(()=>{
  vi.clearAllMocks()
  mocks.prepararCobro.mockRejectedValue(new Error('PASO_ESCRITOR_COBROS'))
  mocks.replay.mockResolvedValue({deduped:true,estado:'CERRADO'})
})
describe('#1348: el cierre no crea BONO',()=>{
  it.each(['COMPLETO','PARCIAL','NO_ENTREGADO'] as const)('preview y commit rechazan nuevo BONO en %s antes de procesar cobros',async(entregado)=>{
    const input=base()
    input.pedidos[0].entregado=entregado
    input.pedidos[0].pagos=[efectivo,bono]
    await expect(uc().execute({...input,dryRun:true})).rejects.toThrow('BONO_NO_ADMITIDO_CIERRE')
    await expect(uc().execute(input)).rejects.toThrow('BONO_NO_ADMITIDO_CIERRE')
    expect(mocks.prepararCobro).not.toHaveBeenCalled()
  })
  it('rechaza venta libre ordinaria, identificada o anónima',async()=>{
    for(const clienteId of ['c1','CONSUMIDOR_FINAL']){
      const input=base()
      input.ventasLibres=[{clienteId,cPacaAgua:1,cPacaHielo:0,cBotellonFab:0,cBotellonDom:0,cBolsaAgua:0,cBolsaHielo:0,pagos:[bono]}]
      await expect(uc().execute(input)).rejects.toThrow('BONO_NO_ADMITIDO_CIERRE')
    }
    expect(mocks.prepararCobro).not.toHaveBeenCalled()
  })
  it('mantiene el código de rechazo de adicional existente',async()=>{
    const input=base()
    input.ventasLibres=[{clienteId:'c1',pedidoOrigenId:'p1',cPacaAgua:1,cPacaHielo:0,cBotellonFab:0,cBotellonDom:0,cBolsaAgua:0,cBolsaHielo:0,pagos:[bono]}]
    await expect(uc().execute(input)).rejects.toThrow('ADICIONAL_PAGO_INVALIDO')
    expect(mocks.prepararCobro).not.toHaveBeenCalled()
  })
  it('otros medios y BONO de monto cero no bloquean el flujo; no se crean cobros de importe cero',async()=>{
    const input=base()
    input.pedidos[0].pagos=[efectivo,{metodo:'BONO',monto:0},{metodo:'NEQUI',monto:100}]
    await expect(uc().execute(input)).rejects.toThrow('PASO_ESCRITOR_COBROS')
    expect(mocks.prepararCobro).toHaveBeenCalledOnce()
  })
  it('replay ya cerrado no repite el débito ni altera un cierre histórico',async()=>{
    const input=base()
    input.pedidos[0].pagos=[bono]
    expect(await uc(true).execute(input)).toMatchObject({deduped:true})
    expect(mocks.replay).toHaveBeenCalledOnce()
    expect(mocks.prepararCobro).not.toHaveBeenCalled()
  })
  it('error 409 explícito permite conservar borrador para revisión, no anunciar éxito',()=>{
    const text='El saldo a favor no es dinero nuevo del embarque.'
    expect(mapCierreError('BONO_NO_ADMITIDO_CIERRE: '+text)).toEqual({status:409,code:'BONO_NO_ADMITIDO_CIERRE',message:text})
  })
})
