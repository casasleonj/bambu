import {describe,it,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const source=readFileSync(join(process.cwd(),'src/app/(app)/embarques/[id]/cerrar/cerrar-client/index.tsx'),'utf8')
describe('#1332 flujo unificado',()=>{
 it('exactamente cuatro pasos Pedidos, Ventas Libres, Gastos y Conciliación, sin paso Preview',()=>{
  const steps=source.slice(source.indexOf('const sections = ['), source.indexOf('return (',source.indexOf('const sections = [')))
  expect([...steps.matchAll(/label:\s*'([^']+)'/g)].map(m=>m[1])).toEqual(['Pedidos','Ventas Libres','Gastos','Conciliación'])
 })
})

import { previewVigente, type ResultadoPreview } from '../preview-cierre'
import { pasoConteoEfectivoValido } from '../wizard-gating'
it('no usa respuesta de otro borrador ni error de otra petición como autorización',()=>{
 const anterior:ResultadoPreview={clave:'a',estado:'ok',datos:{} as never}
 expect(previewVigente(anterior,'b')).toEqual({preview:null,previewLoading:true,previewError:false,previewRechazo:null})
 expect(previewVigente({clave:'a',estado:'error'},'b').previewError).toBe(false)
 expect(previewVigente({clave:'b',estado:'error'},'b').previewError).toBe(true)
 expect(previewVigente({clave:'b',estado:'rechazo',mensaje:'Cambió'},'b').previewRechazo).toBe('Cambió')
 expect(previewVigente(anterior,'a').previewLoading).toBe(false)
})
it('conteo vacío no es $0 cuando se espera dinero; no exige clic si esperado $0',()=>{
 expect(pasoConteoEfectivoValido(120000,false).valido).toBe(false)
 expect(pasoConteoEfectivoValido(120000,true).valido).toBe(true)
 expect(pasoConteoEfectivoValido(0,false).valido).toBe(true)
})
