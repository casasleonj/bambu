import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, uniqueId } from './setup'
import { prisma } from '@/lib/prisma'
import { leerMiRuta } from '@/lib/mi-ruta-servidor'
import type { EstadoEmbarque } from '@prisma/client'

describe('#1331 orden cronológico de preparaciones de Mi Ruta (PostgreSQL real)', () => {
  let usuario: string
  let trabajador: string
  let ajeno: string
  let numeroDia = 0
  const env = new URL(process.env.DATABASE_URL ?? '')
  beforeAll(async () => {
    if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '[::1]'].includes(env.hostname)) {
      throw new Error('Solo laboratorio PostgreSQL local')
    }
    await resetAndSeed()
    const a = await testPrisma.user.create({ data: { username: uniqueId('rutaA'), password: 'no-login', rol: 'REPARTIDOR' } })
    const b = await testPrisma.user.create({ data: { username: uniqueId('rutaB'), password: 'no-login', rol: 'REPARTIDOR' } })
    usuario = a.id
    trabajador = (await testPrisma.trabajador.create({ data: { nombre: 'QA ruta A', rol: 'REPARTIDOR', usaMoto: true, userId: a.id } })).id
    ajeno = (await testPrisma.trabajador.create({ data: { nombre: 'QA ruta B', rol: 'REPARTIDOR', usaMoto: true, userId: b.id } })).id
  })
  afterAll(async () => { await prisma.$disconnect(); await disconnect() })
  const salida = (hora: string) => new Date('2026-12-31T'+hora+':00-05:00')
  const crear = (horaSalida: Date | null, estado: EstadoEmbarque = 'ABIERTO', trabajadorId = trabajador) =>
    testPrisma.embarque.create({ data: { trabajadorId, horaSalida, estado, fecha: salida('00:01'), numeroDia: ++numeroDia } })
  const primero = async () => (await leerMiRuta(usuario, false))?.embarque.id

  it('escoge la próxima salida por hora, incluso con IDs no correlacionados, y conserva el activo', async () => {
    const cinco = await crear(salida('13:00'))
    const dos = await crear(salida('08:30'))
    const uno = await crear(salida('07:00'))
    const tres = await crear(salida('10:00'))
    await crear(salida('11:30'))
    const sinHora = await crear(null)
    const otro = await crear(salida('06:00'), 'EN_RUTA', ajeno)
    expect(await primero()).toBe(uno.id)
    expect(await leerMiRuta(usuario, false, otro.id)).toBeNull()
    await testPrisma.embarque.update({ where: { id: cinco.id }, data: { estado: 'EN_RUTA' } })
    expect(await primero()).toBe(cinco.id)
    await testPrisma.embarque.update({ where: { id: cinco.id }, data: { estado: 'CERRADO' } })
    expect(await primero()).toBe(uno.id)
    await testPrisma.embarque.update({ where: { id: uno.id }, data: { estado: 'CANCELADO' } })
    expect(await primero()).toBe(dos.id)
    await testPrisma.embarque.update({ where: { id: dos.id }, data: { horaSalida: salida('12:30') } })
    expect(await primero()).toBe(tres.id)
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: sinHora.id } })).estado).toBe('ABIERTO')
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: cinco.id } })).estado).toBe('CERRADO')
  })
  it('desempata por número y no prioriza preparados sin hora frente a una programada', async () => {
    await testPrisma.embarque.updateMany({ where: { trabajadorId: trabajador, estado: 'ABIERTO' }, data: { estado:'CANCELADO' } })
    const sinHora = await crear(null)
    const primera = await crear(salida('09:00'))
    const segunda = await crear(salida('09:00'))
    expect(await primero()).toBe(primera.id)
    await testPrisma.embarque.update({ where: { id: primera.id }, data: { estado:'CANCELADO' } })
    expect(await primero()).toBe(segunda.id)
    await testPrisma.embarque.update({ where: { id: segunda.id }, data: { estado:'CANCELADO' } })
    expect(await primero()).toBe(sinHora.id)
    await testPrisma.trabajador.update({ where: { id: trabajador }, data: { activo:false } })
    expect(await leerMiRuta(usuario,false)).toBeNull()
  })
})
