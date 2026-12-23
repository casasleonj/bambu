import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { resetAndSeed, testPrisma, disconnect } from './setup'
import { clasificarFranja } from '@/lib/pedidos-franja'
import { GET } from '@/app/api/cron/generar-recurrentes/route'
import { generarPedidosRecurrentes } from '@/lib/recurrentes'
import { RecurrenteCreateSchema, horaPreferidaHabitualSchema } from '@/lib/recurrentes-create-schema'

describe('QA frecuencia y hora preferida', () => {
  beforeAll(async () => {
    await resetAndSeed()
    await testPrisma.user.upsert({ where: { username: 'system@bambu.local' }, update: {}, create: { username: 'system@bambu.local', nombre: 'Sistema', password: 'x', rol: 'ADMIN', activo: true } })
  })
  beforeEach(() => vi.stubEnv('CRON_SECRET', 'secreto-local-qa-hora'))
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
  afterAll(async () => { vi.useRealTimers(); await disconnect() })
  it('cron fechas 23–28 dic: genera solo días del ciclo y programa la hora exacta', async () => {
    const c = await testPrisma.cliente.create({ data: { nombre: 'Habitual sintético hora', telefono:'3000003421', direccion:'Calle QA', barrio:'Centro', activo:true, limitePedidosFiados:999 } })
    const pt = await testPrisma.plantillaRecurrente.create({ data: {
      clienteId:c.id, activo:true, cadaNDias:2, tipo:'ENVIO', canal:'DOMICILIO', proxGeneracion:new Date('2026-12-24T00:00:00-05:00'),
      horaPreferida:'10:00', productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}
    } })
    vi.useFakeTimers({ toFake: ['Date'] })
    for (const [dia, cantidad] of [[23,0],[24,1],[24,1],[25,1],[26,2],[27,2],[28,3]] as const) {
      vi.setSystemTime(new Date(`2026-12-${dia}T06:00:00-05:00`))
      const res = await GET(new Request('http://localhost/api/cron/generar-recurrentes', {headers:{authorization:'Bearer secreto-local-qa-hora'}}) as never)
      expect(res.status).toBe(200)
      const pedidos = await testPrisma.pedido.findMany({ where:{idOrigen:pt.id}, orderBy:{numero:'asc'}, select:{numero:true,estadoEntrega:true,horaPreferida:true,fechaEntrega:true,entregaNoAntesDe:true} })
      expect(pedidos).toHaveLength(cantidad)
    }
    const pedidos = await testPrisma.pedido.findMany({where:{idOrigen:pt.id},orderBy:{numero:'asc'},select:{numero:true,estadoEntrega:true,horaPreferida:true,fechaEntrega:true,entregaNoAntesDe:true}})
    for(const [i, pedido] of pedidos.entries()) {
      const dia = [24, 26, 28][i]
      expect(pedido.horaPreferida).toBe('10:00')
      expect(pedido.fechaEntrega?.toISOString()).toBe(`2026-12-${dia}T17:00:00.000Z`)
      expect(pedido.entregaNoAntesDe).toBe('10:00')
      expect(clasificarFranja(pedido,new Date(`2026-12-${dia}T06:00:00-05:00`))).toEqual({franja:'mas_tarde',minutosFaltantes:240})
      expect(clasificarFranja(pedido,new Date(`2026-12-${dia}T09:00:00-05:00`))).toEqual({franja:'ya_toca',minutosFaltantes:60})
    }
    vi.useRealTimers()
  })

  it('generación manual anticipada, atrasada, sin hora y con hora inválida legada', async () => {
    const opciones = [
      { tag:'futuro', prox:'2026-12-25', hora:'09:00', fecha:'2026-12-25T17:00:00.000Z', programada:'09:00' },
      { tag:'atrasado', prox:'2026-12-22', hora:'10:00', fecha:'2026-12-23T17:00:00.000Z', programada:'10:00' },
      { tag:'sin-hora', prox:'2026-12-23', hora:null, fecha:null, programada:null },
      { tag:'sin-hora-futuro', prox:'2026-12-26', hora:null, fecha:null, programada:null },
      { tag:'legado', prox:'2026-12-23', hora:'99:99', fecha:null, programada:null },
      { tag:'vencida', prox:'2026-12-23', hora:'05:30', fecha:'2026-12-23T17:00:00.000Z', programada:'05:30' },
      { tag:'medianoche', prox:'2026-12-23', hora:'00:00', fecha:'2026-12-23T17:00:00.000Z', programada:'00:00' },
      { tag:'ultimo-minuto', prox:'2026-12-23', hora:'23:59', fecha:'2026-12-23T17:00:00.000Z', programada:'23:59' },
    ]
    vi.useFakeTimers({toFake:['Date']})
    vi.setSystemTime(new Date('2026-12-23T06:00:00-05:00'))
    const actor = await testPrisma.user.findUniqueOrThrow({where:{username:'system@bambu.local'}})
    try {
      for(const [i, caso] of opciones.entries()) {
        const c = await testPrisma.cliente.create({ data:{ nombre:`QA ${caso.tag}`, telefono:`300000346${i}`, direccion:'Calle QA', barrio:'Centro', activo:true, limitePedidosFiados:999 } })
        const pt = await testPrisma.plantillaRecurrente.create({data:{clienteId:c.id,activo:true,cadaNDias:2,tipo:'ENVIO',canal:'DOMICILIO',proxGeneracion:new Date(`${caso.prox}T00:00:00-05:00`),horaPreferida:caso.hora,productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}})
        const r=await generarPedidosRecurrentes([{recurrenteId:pt.id,decision:'NORMAL'}],new Date(),{actor:{usuarioId:actor.id,proceso:'hub'}})
        expect(r.generados).toHaveLength(1)
        const p=await testPrisma.pedido.findUniqueOrThrow({where:{id:r.generados[0].id}})
        expect(p.fechaEntrega?.toISOString() ?? null).toBe(caso.fecha)
        expect(p.entregaNoAntesDe).toBe(caso.programada)
        if (caso.tag === 'vencida') expect(clasificarFranja(p, new Date())).toEqual({ franja: 'ya_toca', minutosFaltantes: -30 })
        if (caso.tag === 'medianoche') expect(clasificarFranja(p, new Date())).toEqual({ franja: 'ya_toca', minutosFaltantes: -360 })
        if (caso.tag === 'ultimo-minuto') expect(clasificarFranja(p, new Date())).toEqual({ franja: 'mas_tarde', minutosFaltantes: 1079 })
      }
    } finally { vi.useRealTimers() }
  })

  it('domingo pasa al lunes sin perder hora y el ciclo se conserva', async () => {
    const c = await testPrisma.cliente.create({ data:{nombre:'QA domingo',telefono:'3000003470',direccion:'Calle QA',barrio:'Centro',activo:true,limitePedidosFiados:999} })
    const pt=await testPrisma.plantillaRecurrente.create({data:{clienteId:c.id,activo:true,cadaNDias:2,tipo:'ENVIO',canal:'DOMICILIO',proxGeneracion:new Date('2026-12-27T00:00:00-05:00'),horaPreferida:'09:00',productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}})
    vi.useFakeTimers({toFake:['Date']})
    try {
      for (const dia of [27,28]) {
        vi.setSystemTime(new Date(`2026-12-${dia}T06:00:00-05:00`))
        const res=await GET(new Request('http://localhost/api/cron/generar-recurrentes',{headers:{authorization:'Bearer secreto-local-qa-hora'}}) as never)
        expect(res.status).toBe(200)
        expect(await testPrisma.pedido.count({where:{idOrigen:pt.id}})).toBe(dia===27?0:1)
      }
      const p=await testPrisma.pedido.findFirstOrThrow({where:{idOrigen:pt.id}})
      expect(p.fechaEntrega?.toISOString()).toBe('2026-12-28T17:00:00.000Z')
      expect(p.entregaNoAntesDe).toBe('09:00')
    } finally { vi.useRealTimers() }
  })
  it('rechaza una nueva hora inválida sin prohibir plantilla sin hora', () => {
    const base={clienteId:'cliente',productos:{pacaAgua:5}}
    for (const hora of ['99:99','24:00','10:60','9:00']) {
      expect(RecurrenteCreateSchema.safeParse({...base,horaPreferida:hora}).success).toBe(false)
      expect(horaPreferidaHabitualSchema.safeParse(hora).success).toBe(false)
    }
    for(const hora of ['00:00','09:00','10:00','23:59',null,undefined]) {
      expect(RecurrenteCreateSchema.safeParse({...base,horaPreferida:hora}).success).toBe(true)
    }
  })
})
