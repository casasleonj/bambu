import { describe, it, expect } from 'vitest'
import { agruparPedidosCierre } from '../tarjeta-pedido'

describe('#1332 C1b agrupación visual de tarjetas', () => {
  it('normaliza espacios y mayúsculas, conserva primera aparición y orden, no mezcla desconocidos', () => {
    const pedidos = [
      {id:'p1',barrioCli:' San José '},
      {id:'p2',barrioCli:null},
      {id:'p3',barrioCli:'san  josé'},
      {id:'p4',barrioCli:'San Jose'},
      {id:'p5',barrioCli:'  '},
      ...Array.from({length:7},(_,i)=>({id:'p'+(i+6),barrioCli:'San José'})),
    ]
    const grupos = agruparPedidosCierre(pedidos)
    expect(grupos.map(g=>g.nombre)).toEqual(['San José','Sin barrio','San Jose'])
    expect(grupos[0].pedidos.map(p=>p.id)).toEqual(['p1','p3','p6','p7','p8','p9','p10','p11','p12'])
    expect(grupos[1].pedidos.map(p=>p.id)).toEqual(['p2','p5'])
    expect(grupos.flatMap(g=>g.pedidos)).toHaveLength(12)
    expect(pedidos.map(p=>p.id)).toEqual(Array.from({length:12},(_,i)=>'p'+(i+1)))
  })
})
