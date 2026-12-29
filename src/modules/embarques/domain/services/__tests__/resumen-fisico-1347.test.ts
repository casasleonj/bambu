import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { leerResumenFisicoEmbarques, leerRepartidoresRango } from '../resumen-fisico.service'
import { FLAG_ENTREGA_VIVA } from '@/lib/entrega-fisica-viva'
import { ACCION_ACUMULADO_SALIDA } from '@/lib/entregado-misiones-anteriores'
import { proyectarDisponibilidadFisica } from '../disponibilidad-fisica.service'

const embarque = { id: 'mision', estado: 'ABIERTO', createdAt: new Date('2026-12-26T12:00:00Z') }
const carga = (cantidad: number) => [{ producto: 'PACA_AGUA', cantidad }]

describe('#1347: misma proyección de compromiso para lista y detalle', () => {
  it('20 cargadas, cero pedidos: 20 libres', () => {
    const d = proyectarDisponibilidadFisica({ embarque, cargas: carga(20), movimientos: [], atribuidos: 0, pedidos: [] })
    expect(d.disponible.PACA_AGUA).toBe(20)
    expect(d.comprometido.PACA_AGUA).toBe(0)
  })
  it('30 cargadas, 6 entregadas, 20 comprometidas: solo 4 libres en modo vivo', () => {
    const d = proyectarDisponibilidadFisica({
      embarque: { ...embarque, estado: 'EN_RUTA' },
      cargas: carga(30), atribuidos: 1,
      movimientos: [{ tipo: 'ENTREGA', producto: 'PACA_AGUA', cantidad: 6, origen: 'VEHICULO', metadata: { captura: 'ENTREGA_PEDIDO', pedidoId: 'p' } }],
      pedidos: [{ id: 'p', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', items: [{ producto: 'PACA_AGUA', cantPedido: 26, cantEntrega: 6, cantRegaloPedido: 0, cantRegaloEntrega: 0 }] }],
    })
    expect(d.custodia.PACA_AGUA).toBe(24)
    expect(d.comprometido.PACA_AGUA).toBe(20)
    expect(d.disponible.PACA_AGUA).toBe(4)
  })
})


afterEach(() => vi.unstubAllEnvs())

const fuente = (id: string, cargadas: number, estado = 'ABIERTO') => ({
  ...embarque, id, estado, pacasAgua: cargadas, pacasHielo: 0,
  productos: [{ producto: 'PACA_AGUA', cargadas, devueltas: 0, rotas: 0 }],
  cargas: [{ id: id+'-carga', createdAt: embarque.createdAt, productos: carga(cargadas) }],
  movimientos: [],
})
const pedido = (embarqueId: string, id: string, cantPedido: number, cantEntrega = 0, cantRegaloPedido = 0, cantRegaloEntrega = 0) => ({
  embarqueId, id, origen: 'PEDIDO', embarqueOrigenId: null, estadoEntrega: 'EN_RUTA', canal: 'DOMICILIO',
  fecha: embarque.createdAt, entregadoAt: cantEntrega || cantRegaloEntrega ? embarque.createdAt : null, entregadoPorId:'t',
  _count:{ajustesCantidad:0,reduccionesComerciales:0},
  items: [{ producto: 'PACA_AGUA', cantPedido, cantEntrega, cantRegaloPedido, cantRegaloEntrega }],
})
let secuenciaMovimiento=0
const movimiento = (embarqueId: string, tipo: string, cantidad: number, metadata: unknown = null, cargaId: string|null = null) =>
  ({ id:'mov-'+(++secuenciaMovimiento), embarqueId, tipo, producto: 'PACA_AGUA', cantidad, origen: 'VEHICULO', metadata, cargaId, createdAt:embarque.createdAt, embarque:{trabajadorId:'t'} })

function base(embarques: ReturnType<typeof fuente>[], pedidos: ReturnType<typeof pedido>[] = [], movimientos: ReturnType<typeof movimiento>[] = []) {
  const mock = {
    embarque: { findMany: vi.fn(async () => embarques) },
    embarqueMovimiento: { findMany: vi.fn(async (args: Prisma.EmbarqueMovimientoFindManyArgs) => args.where?.metadata
      ? movimientos.filter(m=>['ENTREGA','PROMOCION'].includes(m.tipo) && (m.metadata as {captura?:string}|null)?.captura==='ENTREGA_PEDIDO') : movimientos) },
    pedido: { findMany: vi.fn(async (args: Prisma.PedidoFindManyArgs) => {
      const filtro=args.where?.id as {in?:string[]}|undefined
      return filtro?.in ? pedidos.filter(p=>filtro.in!.includes(p.id)) : pedidos
    }) },
    pedidoItem: { findMany: vi.fn(async () => []) },
    historial: { findMany: vi.fn(async (_args: Prisma.HistorialFindManyArgs) => [] as Array<{ id:string; registroId:string; accion:string; datos:string; fecha:Date }>) },
  }
  return { mock, db: mock as unknown as Prisma.TransactionClient }
}

describe('#1347/#1366: lector físico por lote', () => {
  it('no suma asignados a carga ni usa pedidos truncados, consultas por lote de evidencia en modo vivo', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '2020-01-01')
    const { mock, db } = base([fuente('a', 20), fuente('b', 30, 'EN_RUTA'), fuente('c', 100)],
      [pedido('b', 'parcial', 26, 6), ...Array.from({length: 60}, (_, i) => pedido('c', 'p'+i, 1))],
      [movimiento('b', 'ENTREGA', 6, { captura: 'ENTREGA_PEDIDO', pedidoId: 'parcial' })])
    const r = await leerResumenFisicoEmbarques(db, ['a','b','c','a'])
    expect(r.get('a')).toMatchObject({ verificacion:'VERIFICADA', cargadas: { PACA_AGUA:20 }, asignadasPedidos:{PACA_AGUA:0}, entregadasPedidos:{PACA_AGUA:0}, comprometidas:{ PACA_AGUA:0 }, disponibles:{ PACA_AGUA:20 } })
    expect(r.get('b')).toMatchObject({ cargadas:{ PACA_AGUA:30 }, asignadasPedidos:{PACA_AGUA:26}, entregadasPedidos:{PACA_AGUA:6}, entregadasVentaLibre:{PACA_AGUA:0}, custodia:{ PACA_AGUA:24 }, comprometidas:{ PACA_AGUA:20 }, disponibles:{ PACA_AGUA:4 } })
    expect(r.get('c')).toMatchObject({ comprometidas:{ PACA_AGUA:60 }, disponibles:{ PACA_AGUA:40 } })
    expect(mock.embarque.findMany).toHaveBeenCalledTimes(1)
    expect(mock.embarqueMovimiento.findMany).toHaveBeenCalledTimes(2)
    expect(mock.pedido.findMany).toHaveBeenCalledTimes(2)
    expect(mock.historial.findMany).toHaveBeenCalledTimes(3)
  })
  it('recargas y regalo físico pendiente no se duplican; retorno de botellón no genera libre', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '2020-01-01')
    const e = fuente('recarga', 30, 'EN_RUTA')
    e.cargas = [{ ...e.cargas[0], productos: carga(20) }, { id:'recarga-2', createdAt:embarque.createdAt, productos:carga(10) }]
    const { db } = base([e], [pedido(e.id, 'p', 12, 2, 3, 1)],
      [movimiento(e.id,'RECARGA',10,null,'recarga-2'), movimiento(e.id,'ENTREGA',2,{captura:'ENTREGA_PEDIDO',pedidoId:'p'}),
        movimiento(e.id,'PROMOCION',1,{captura:'ENTREGA_PEDIDO',pedidoId:'p'}), {...movimiento(e.id,'RETORNO',1,{tipoEnvase:'RECOGIDO'}), producto:'BOTELLON'}])
    const r = (await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)
    expect(r).toMatchObject({ cargadas:{PACA_AGUA:30}, recargas:{PACA_AGUA:10}, custodia:{PACA_AGUA:27},
      comprometidas:{PACA_AGUA:12}, disponibles:{PACA_AGUA:15}, salidas:{ledger:{PACA_AGUA:3}} })
  })
  it('no fabrica disponibilidad de histórico sin ledger, espejo divergente o misión terminal', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '2020-01-01')
    const legado = fuente('legado',20); legado.cargas = []
    const diverge = fuente('diverge',20); diverge.cargas[0].productos = carga(10)
    const {db} = base([legado, diverge, fuente('cerrado',20,'CERRADO'), fuente('cancelado',20,'CANCELADO')])
    const r = await leerResumenFisicoEmbarques(db,['legado','diverge','cerrado','cancelado'])
    for (const id of ['legado','diverge']) expect(r.get(id)).toMatchObject({ cargaDeclarada:{PACA_AGUA:20}, cargadas:null, disponibles:null, verificacion:'NO_VERIFICADA' })
    for (const id of ['cerrado','cancelado']) expect(r.get(id)).toMatchObject({ cargadas:{PACA_AGUA:20}, disponibles:null, custodia:null, verificacion:'TERMINAL' })
  })
  it('déficit de compromisos no es mercancía libre negativa; custodia negativa es no verificada', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '2020-01-01')
    const {db} = base([fuente('d',5),fuente('i',5)], [pedido('d','p',7)], [movimiento('i','ENTREGA',6)])
    const r = await leerResumenFisicoEmbarques(db,['d','i'])
    expect(r.get('d')).toMatchObject({ disponibles:{PACA_AGUA:0}, deficit:{PACA_AGUA:2} })
    expect(r.get('i')).toMatchObject({ disponibles:null, deficit:null, verificacion:'NO_VERIFICADA', motivosNoVerificacion:['CUSTODIA_INCONSISTENTE'] })
  })
  it('pedido sin línea física o retorno a inspección antes del cierre no permite prometer stock', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '2020-01-01')
    const sinItems = { ...pedido('a','p',5), items: [] }
    const { db } = base([fuente('a',20), fuente('b',20)], [sinItems], [movimiento('b','RETORNO',5)])
    const r = await leerResumenFisicoEmbarques(db,['a','b'])
    expect(r.get('a')).toMatchObject({ comprometidas:null, disponibles:null, verificacion:'NO_VERIFICADA' })
    expect(r.get('b')).toMatchObject({ disponibles:null, verificacion:'NO_VERIFICADA', motivosNoVerificacion:['RETORNO_PENDIENTE'] })
  })
  it('legacy con entrega y regalo sin hecho atribuido no certifica stock libre', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '')
    const { db } = base([fuente('a',20)], [pedido('a','p',5,2,1,1)])
    expect((await leerResumenFisicoEmbarques(db,['a'])).get('a')).toMatchObject({ disponibles:null, verificacion:'NO_VERIFICADA', motivosNoVerificacion:['ENTREGA_SIN_EVIDENCIA'] })
  })
  it('legacy: descuenta anteriores y suma pedidos soltados de cada misión, no del acumulado común', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '')
    const { db, mock } = base([fuente('a',20), fuente('b',30)], [pedido('a','p',15,9)])
    const fila = (id:string, p:string, e:string, cant:number, dia:number) => ({
      id, registroId:p, accion:ACCION_ACUMULADO_SALIDA,
      datos:JSON.stringify({embarqueId:e, acumulado:{cPacaAguaEnt:cant}}),
      fecha:new Date(2026,11,dia),
    })
    const propias = [fila('b1','s','b',5,26)]
    const historial = [...propias, fila('p1','p','prev',4,25), fila('s1','s','prev',2,24)]
    mock.historial.findMany.mockImplementation(async args => {
      if (args.where?.entidad !== 'Pedido') return []
      if (args.where?.OR) return propias
      if (args.where?.accion === 'UPDATE') return []
      return historial
    })
    const r = await leerResumenFisicoEmbarques(db,['a','b'])
    expect(r.get('a')).toMatchObject({ custodia:{PACA_AGUA:15}, comprometidas:{PACA_AGUA:6}, disponibles:{PACA_AGUA:9}, salidas:{pedidos:{PACA_AGUA:5}} })
    expect(r.get('b')).toMatchObject({ custodia:{PACA_AGUA:27}, disponibles:{PACA_AGUA:27}, salidas:{pedidos:{PACA_AGUA:3}} })
    expect(mock.historial.findMany).toHaveBeenCalledTimes(6)
    expect(mock.pedidoItem.findMany).toHaveBeenCalledTimes(1)
  })
  it('modo legado con 2 embarques conserva número de consultas acotado, sin recalcular acumulado por lista', async () => {
    vi.stubEnv(FLAG_ENTREGA_VIVA, '')
    const {db,mock} = base([fuente('a',20),fuente('b',30)], [pedido('a','p',5), pedido('b','q',3)])
    const r = await leerResumenFisicoEmbarques(db,['a','b'])
    expect(r.get('a')?.disponibles?.PACA_AGUA).toBe(15)
    expect(r.get('b')?.disponibles?.PACA_AGUA).toBe(27)
    expect(mock.pedido.findMany).toHaveBeenCalledTimes(1)
    expect(mock.historial.findMany).toHaveBeenCalledTimes(5)
  })
})

it('consulta repartidores por embarques históricos del rango, sin exigir trabajador activo', async () => {
  const where = { fecha: { gte: new Date('2026-12-25T05:00:00Z'), lt: new Date('2026-12-26T05:00:00Z') }, estado: 'CERRADO' as const }
  const findMany = vi.fn(async () => [{id:'histórico',nombre:'Repartidor histórico'}])
  const db = { trabajador: { findMany } } as unknown as Pick<Prisma.TransactionClient,'trabajador'>
  expect(await leerRepartidoresRango(db,where)).toEqual([{id:'histórico',nombre:'Repartidor histórico'}])
  expect(findMany).toHaveBeenCalledWith({where:{embarques:{some:where}},select:{id:true,nombre:true},orderBy:[{nombre:'asc'},{id:'asc'}]})
})

describe('#1375 entrega anterior con regalo pendiente: no es salida de esta misión',()=>{
  it('80 cargadas, 81 pedidas con precio + 1 regalo, 5 pagadas ya entregadas y acreditadas antes de crear: 77 comprometidas, 3 libres',async()=>{
    vi.stubEnv(FLAG_ENTREGA_VIVA,'')
    const e=fuente('mision-1375',80,'EN_RUTA')
    const p=pedido(e.id,'p-1375',21,5,1,0)
    const otros=Array.from({length:4},(_,i)=>pedido(e.id,`p-${i}`,15))
    const anterior=new Date('2026-12-25T12:00:00Z')
    p.entregadoAt=anterior
    const {db,mock}=base([e],[p,...otros])
    const h={id:'hecho-1375',registroId:p.id,accion:'UPDATE',fecha:new Date('2026-12-25T12:00:01Z'),datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:anterior.toISOString(),regalosPedido:true,eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5,cantidadConPrecio:5,cantidadRegalo:0}]}})}
    mock.historial.findMany.mockImplementation(async args=>{
      const where=args.where as Prisma.HistorialWhereInput|undefined
      if(where?.accion==='UPDATE'&&where?.registroId) return [h]
      return []
    })
    const r=(await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)
    expect(r).toMatchObject({verificacion:'VERIFICADA',cargadas:{PACA_AGUA:80},comprometidas:{PACA_AGUA:77},asignadasPedidos:{PACA_AGUA:77},entregadasPedidos:{PACA_AGUA:0},custodia:{PACA_AGUA:80},disponibles:{PACA_AGUA:3}})
  })
})
