// PostgreSQL real, datos sintéticos propios. No reinicia ni siembra otras bases.
import { finalizarTelefonoUnicoAdmin } from '@/lib/clientes-unificar-admin'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Prisma, PrismaClient } from '@prisma/client'
import { claveTelefonoCliente, esTelefonoClienteOcupado } from '@/lib/clientes-telefono'
import { exigirTelefonoClienteDisponible } from '@/lib/clientes-telefono-db'

import { prepararBase759, urlBase759 } from './clientes-759-db'
const db = new PrismaClient({ datasources: { db: { url: urlBase759('implementacion') } } })
const otra = new PrismaClient({ datasources: { db: { url: urlBase759('implementacion') } } })
const propios: string[] = []
let secuencia = 0
const prefijo = `759-${randomUUID()}`
function telefono() { return `300759${String(++secuencia).padStart(4, '0')}` }
async function crear(tel: string, activo = true) {
  const c = await db.cliente.create({ data: { id: `${prefijo}-${++secuencia}`, nombre: 'Cliente sintético #759', telefono: tel, activo } })
  propios.push(c.id)
  return c
}
beforeAll(async () => { await prepararBase759('implementacion') }, 90000)

afterAll(async () => {
  await db.contactoCliente.deleteMany({ where: { clienteId: { in: propios } } })
  await db.cliente.deleteMany({ where: { id: { in: propios } } })
  await db.$disconnect()
  await otra.$disconnect()
})

describe('#759 teléfono principal único', () => {
  it.each(['300 759 0000', '+57 (300) 759-0000', '00573007590000'])('JS y SQL producen la misma clave para %s', async t => {
    const [r] = await db.$queryRaw<Array<{ clave: string }>>`SELECT public.cliente_telefono_clave_759(${t}) AS clave`
    expect(r.clave).toBe(claveTelefonoCliente(t))
    expect(r.clave).toBe('573007590000')
  })
  it('rechaza otra ficha con formato equivalente e incluye inactivos', async () => {
    const t = telefono()
    await crear(t, false)
    await expect(exigirTelefonoClienteDisponible(db, `+57 ${t}`)).rejects.toMatchObject({ code: 'CLIENTE_TELEFONO_DUPLICADO' })
    const error = await crear(`0057${t}`).catch((e: unknown) => e)
    expect(esTelefonoClienteOcupado(error)).toBe(true)
  })
  it('dos altas concurrentes dejan exactamente una ficha, incluso sin preconsulta', async () => {
    const t = telefono()
    const r = await Promise.allSettled([crear(t), crear(`57${t}`)])
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1)
    expect(r.filter(x => x.status === 'rejected')).toHaveLength(1)
    expect(await db.cliente.count({ where: { id: { in: propios }, telefono: { in: [t, `57${t}`] } } })).toBe(1)
  })
  it('un cambio de número ocupado revierte toda la actualización', async () => {
    const a = await crear(telefono()), b = await crear(telefono())
    await expect(db.cliente.update({ where: { id: b.id }, data: { telefono: `57${a.telefono}`, nombre: 'No debe persistir' } })).rejects.toBeDefined()
    expect(await db.cliente.findUnique({ where: { id: b.id } })).toMatchObject({ telefono: b.telefono, nombre: b.nombre })
  })
  it('editar la misma ficha con formato equivalente funciona', async () => {
    const c = await crear(telefono())
    await exigirTelefonoClienteDisponible(db, `57${c.telefono}`, c.id)
    expect((await db.cliente.update({ where: { id: c.id }, data: { telefono: `57${c.telefono}` } })).id).toBe(c.id)
  })
  it('cambiar o borrar libera únicamente el número anterior', async () => {
    const c = await crear(telefono()), nuevo = telefono()
    await db.cliente.update({ where: { id: c.id }, data: { telefono: nuevo } })
    await crear(c.telefono)
    await db.cliente.delete({ where: { id: c.id } })
    await crear(nuevo)
  })
  it('rollback no deja una reserva fantasma ni libera el número vigente', async () => {
    const c = await crear(telefono()), nuevo = telefono()
    await expect(db.$transaction(async tx => {
      await tx.cliente.update({ where: { id: c.id }, data: { telefono: nuevo } })
      throw new Error('rollback sintético')
    })).rejects.toThrow('rollback sintético')
    await crear(nuevo)
    await expect(crear(c.telefono)).rejects.toBeDefined()
  })
  it('upsert del mismo ID conserva la ficha y no permite cambiar a un teléfono ajeno', async () => {
    const c = await crear(telefono()), ajeno = await crear(telefono())
    const data = { id: c.id, nombre: c.nombre, telefono: c.telefono }
    expect((await db.cliente.upsert({ where: { id: c.id }, create: data, update: { nombre: 'Mismo cliente' } })).id).toBe(c.id)
    await expect(db.cliente.upsert({ where: { id: c.id }, create: data, update: { telefono: ajeno.telefono } })).rejects.toBeDefined()
  })
  it('un upsert que solo cambia nombre no reserva el teléfono descartado de CREATE', async () => {
    const c = await crear(telefono()), descartado = telefono()
    await db.cliente.upsert({ where: { id: c.id }, create: { id: c.id, nombre: c.nombre, telefono: descartado }, update: { nombre: 'Nombre editado' } })
    expect((await db.cliente.findUniqueOrThrow({ where: { id: c.id } })).telefono).toBe(c.telefono)
    expect((await crear(descartado)).telefono).toBe(descartado)
  })
  it('un contacto de otra ficha también exige revisión en la API', async () => {
    const c = await crear(telefono()), t = telefono()
    await db.contactoCliente.create({ data: { clienteId: c.id, nombre: 'Contacto sintético', telefono: `57${t}` } })
    await expect(exigirTelefonoClienteDisponible(db, t)).rejects.toMatchObject({ existente: { id: c.id } })
  })
  it('el rol de aplicación puede escribir sin permisos para borrar evidencia o truncar reservas', async () => {
    const roles = await db.$queryRaw<Array<{ rolname: string }>>`SELECT rolname FROM pg_roles WHERE rolname='app_write'`
    if (!roles.length) throw new Error('Falta app_write para comprobar permisos de producción')
    await db.$executeRaw`GRANT USAGE ON SCHEMA public TO app_write`
    await db.$executeRaw`GRANT SELECT, INSERT, UPDATE, DELETE ON public."Cliente" TO app_write`
    const id = `${prefijo}-rol`, t = telefono()
    propios.push(id)
    await db.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET LOCAL ROLE app_write')
      await tx.cliente.create({ data: { id, nombre: 'Cliente sintético rol', telefono: t } })
      const [permisos] = await tx.$queryRaw<Array<{ borrar: boolean; truncar: boolean }>>`
        SELECT has_table_privilege(current_user,'public."ClienteUnificacion"','DELETE') AS borrar,
          has_table_privilege(current_user,'public."ClienteTelefonoReserva"','TRUNCATE') AS truncar`
      expect(permisos).toEqual({ borrar: false, truncar: false })
    })
    expect(await db.cliente.findUnique({ where: { id } })).not.toBeNull()
  })
  it('no certifica un índice de otra columna aunque tenga el mismo nombre', async () => {
    const autor = await db.user.create({ data: { username: `admin-${randomUUID()}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
    await db.$executeRaw`CREATE UNIQUE INDEX "Cliente_telefono_unico_759" ON public."Cliente"(id)`
    try { await expect(finalizarTelefonoUnicoAdmin(db, autor.id)).rejects.toThrow(/no protege exactamente/) }
    finally {
      await db.$executeRaw`DROP INDEX public."Cliente_telefono_unico_759"`
      await db.user.delete({ where: { id: autor.id } })
    }
  })

  it('finaliza con índice único solo cuando no quedan grupos duplicados', async () => {
    const autor = await db.user.create({ data: { username: `admin-${randomUUID()}`, nombre: 'Admin sintético', password: 'NO-LOGIN', rol: 'ADMIN' } })
    try {
      expect(await finalizarTelefonoUnicoAdmin(db, autor.id)).toEqual({ estado: 'INDICE_UNICO_VERIFICADO' })
      expect(await finalizarTelefonoUnicoAdmin(db, autor.id)).toEqual({ estado: 'INDICE_UNICO_VERIFICADO' })
    } finally { await db.user.delete({ where: { id: autor.id } }) }
  })
  it.each([Prisma.TransactionIsolationLevel.RepeatableRead, Prisma.TransactionIsolationLevel.Serializable])('una fotografía vieja no puede duplicar una alta posterior (%s)', async aislamiento => {
    const t = telefono()
    let publicar: () => void = () => undefined
    let continuar: () => void = () => undefined
    const leido = new Promise<void>(r => { publicar = r })
    const seguir = new Promise<void>(r => { continuar = r })
    const pendiente = otra.$transaction(async tx => {
      await tx.cliente.count()
      publicar()
      await seguir
      await tx.cliente.create({ data: { nombre: 'No debe crearse', telefono: `57${t}` } })
    }, { isolationLevel: aislamiento, timeout: 10000 })
    const resultado = pendiente.catch((e: unknown) => e)
    await leido
    await crear(t)
    continuar()
    expect(await resultado).toBeInstanceOf(Error)
    expect(await db.cliente.count({ where: { telefono: { in: [t, `57${t}`] } } })).toBe(1)
  })
})
