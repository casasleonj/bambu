// @tests Generación automática diaria de habituales (#1235), contra Postgres real:
//   1. realinearRecurrentesAtrasadas lleva a hoy solo las activas atrasadas;
//   2. correr el cron dos veces el mismo día crea un solo pedido;
//   3. el cron no adelanta habituales de días siguientes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect } from './setup'
import { realinearRecurrentesAtrasadas } from '@/lib/recurrentes'

const hoyBogota = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const inicioDe = (fecha: string) => new Date(`${fecha}T00:00:00-05:00`)
const masDias = (fecha: string, n: number) => {
  const d = inicioDe(fecha)
  d.setUTCDate(d.getUTCDate() + n)
  return d
}
const esDomingoHoy = () => new Date(`${hoyBogota()}T12:00:00Z`).getUTCDay() === 0

async function plantilla(tag: string, proxGeneracion: Date, activo = true) {
  const cliente = await testPrisma.cliente.create({
    data: {
      nombre: `Cron ${tag}`,
      telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`,
      direccion: 'Calle 1',
      limitePedidosFiados: 999,
      activo: true,
    },
  })
  const pt = await testPrisma.plantillaRecurrente.create({
    data: {
      clienteId: cliente.id,
      activo,
      cadaNDias: 7,
      tipo: 'ENVIO',
      canal: 'DOMICILIO',
      proxGeneracion,
      ultimaGeneracion: null,
      productos: { create: [{ producto: 'PACA_AGUA', cantidad: 5 }] },
    },
  })
  return pt.id
}

async function correrCron() {
  const { GET } = await import('@/app/api/cron/generar-recurrentes/route')
  process.env.CRON_SECRET = 'secreto-cron-diario'
  return GET(new Request('http://localhost/api/cron/generar-recurrentes', {
    method: 'GET',
    headers: { authorization: 'Bearer secreto-cron-diario' },
  }) as never)
}

describe('Habituales — cron diario (#1235)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    await testPrisma.user.upsert({
      where: { username: 'system@bambu.local' },
      update: {},
      create: { username: 'system@bambu.local', nombre: 'Sistema', password: 'x', rol: 'ADMIN', activo: true },
    })
  })

  afterAll(async () => {
    await disconnect()
  })

  it('realinea a hoy solo las plantillas activas atrasadas', async () => {
    const hoy = hoyBogota()
    const atrasada = await plantilla('atrasada', masDias(hoy, -20))
    const futura = await plantilla('futura', masDias(hoy, 3))
    const inactiva = await plantilla('inactiva', masDias(hoy, -20), false)

    const n = await realinearRecurrentesAtrasadas()
    expect(n).toBeGreaterThanOrEqual(1)

    const leer = (id: string) => testPrisma.plantillaRecurrente.findUniqueOrThrow({ where: { id } })
    expect((await leer(atrasada)).proxGeneracion?.toISOString()).toBe(inicioDe(hoy).toISOString())
    expect((await leer(futura)).proxGeneracion?.toISOString()).toBe(masDias(hoy, 3).toISOString())
    expect((await leer(inactiva)).proxGeneracion?.toISOString()).toBe(masDias(hoy, -20).toISOString())
  })

  it('dos corridas el mismo día crean un solo pedido y no adelantan los de mañana', async () => {
    const hoy = hoyBogota()
    const deHoy = await plantilla('de-hoy', inicioDe(hoy))
    const deManana = await plantilla('de-manana', masDias(hoy, 1))

    expect((await correrCron()).status).toBe(200)
    expect((await correrCron()).status).toBe(200)

    expect(await testPrisma.pedido.count({ where: { idOrigen: deHoy } })).toBe(esDomingoHoy() ? 0 : 1)
    expect(await testPrisma.pedido.count({ where: { idOrigen: deManana } })).toBe(0)
  })
})
