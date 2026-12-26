import { describe, expect, it } from 'vitest'
import { emptyStock } from '@/lib/embarque-capacidad'
import { elegiblesEscasez, sugerirCandidatoEscasez, type CandidatoEscasez } from '../elegibilidad-reasignacion.service'

const candidato = (id: string, cambios: Partial<CandidatoEscasez> = {}): CandidatoEscasez => ({
  id, clienteId: id, negocioId: null, embarqueId: 'ruta', estado: 'EN_RUTA',
  protegidoTitular: false, protegidoNegocio: false, tienePagoOAnticipo: false, tieneEntrega: false,
  pendiente: { ...emptyStock(), PACA_AGUA: 5, PACA_HIELO: 2 }, ordenVisita: 1, ...cambios,
})
const evaluar = (candidatos: CandidatoEscasez[]) => elegiblesEscasez({
  embarqueId: 'ruta', pedidoOrigenId: 'origen', clienteOrigenId: 'original',
  deficit: { ...emptyStock(), PACA_AGUA: 5, PACA_HIELO: 2 }, candidatos,
})

describe('#452 filtro conservador de reasignación sin escrituras', () => {
  it('no afecta un protegido, anticipado, ya entregado, ajeno o insuficiente por producto', () => {
    expect(evaluar([
      candidato('titular', { protegidoTitular: true }),
      candidato('negocio', { protegidoNegocio: true }),
      candidato('pago', { tienePagoOAnticipo: true }),
      candidato('entrega', { tieneEntrega: true }),
      candidato('ajeno', { embarqueId: 'otro' }),
      candidato('pendiente', { estado: 'PENDIENTE' }),
      candidato('insuficiente', { pendiente: { ...emptyStock(), PACA_AGUA: 7, PACA_HIELO: 0 } }),
      candidato('mismo_cliente', { clienteId: 'original' }),
      candidato('elegible'),
    ]).map(c => c.id)).toEqual(['elegible'])
  })
  it('sugiere último según orden real, nunca inventa desempate', () => {
    const primero = candidato('primero', { ordenVisita: 1 })
    const ultimo = candidato('ultimo', { ordenVisita: 9 })
    expect(sugerirCandidatoEscasez(evaluar([primero, ultimo]))?.id).toBe('ultimo')
    expect(sugerirCandidatoEscasez(evaluar([primero, candidato('empate')]))).toBeNull()
    expect(sugerirCandidatoEscasez(evaluar([primero, candidato('sin_orden', { ordenVisita: null })]))).toBeNull()
  })
  it('prioriza reconsiderar el destino ya afectado; no sugiere nuevo si dejó de ser elegible', () => {
    const a = candidato('a', { clienteId: 'tit', negocioId: 'negocio-a', ordenVisita: 1 })
    const b = candidato('b', { clienteId: 'tit', negocioId: 'negocio-b', ordenVisita: 9 })
    expect(sugerirCandidatoEscasez(evaluar([a, b]), { clienteId: 'tit', negocioId: 'negocio-a' })?.id).toBe('a')
    expect(sugerirCandidatoEscasez(evaluar([b]), { clienteId: 'tit', negocioId: 'negocio-a' })).toBeNull()
  })
})
