import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, appendFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetAndSeed, testPrisma, disconnect, getAdminUser } from './setup'
import {
  conciliarGastosHistoricos, prepararGastosHistoricos, identidadConexionGastos, FUENTE_EFECTIVO_HISTORICO,
} from '@/lib/gastos-historicos-755'
import { resumirGastosPorMedio } from '@/lib/gastos-medios'
import { startOfDayInBogota } from '@/lib/date-helpers'

const prefijo = 'conc755-'
const corte = '2020-02-02T00:00:00.000Z'
const conexion = identidadConexionGastos('postgresql://prueba:omitida@localhost:5433/bambu755codex13')
let actorId = ''
const escribir = { conexion, soloValidar: false, autorizacion: 'Autorización SINTÉTICA de la prueba' }

function crear(id: string, extra: Partial<Prisma.GastoUncheckedCreateInput> = {}) {
  return testPrisma.gasto.create({ data: {
    id: prefijo + id, categoria: 'SERVICIOS', descripcion: 'Factura sintética', monto: '12345.67',
    fecha: new Date('2020-01-20T05:00:00Z'), createdAt: new Date('2020-01-21T12:00:00Z'),
    createdById: actorId, ...extra,
  } })
}
const censar = () => prepararGastosHistoricos(testPrisma, conexion, corte)
const opciones = () => ({ ...escribir, usuarioId: actorId })
const buscarAuditoria = (id: string) => testPrisma.historial.findMany({ where: { entidad: 'Gasto', registroId: prefijo + id } })

describe('#755 conciliación histórica explícita (PostgreSQL real)', () => {
  beforeAll(async () => { await resetAndSeed(); actorId = (await getAdminUser()).id })
  beforeEach(async () => {
    await testPrisma.historial.deleteMany({ where: { registroId: { startsWith: prefijo } } })
    await testPrisma.gasto.deleteMany({ where: { id: { startsWith: prefijo } } })
    await testPrisma.cierreDia.deleteMany({ where: { id: { startsWith: prefijo } } })
  })
  afterAll(async () => { await disconnect() })

  it('censa por creación, no por fecha del gasto, y respeta orígenes/medios/anulaciones', async () => {
    await crear('antiguo')
    await crear('fecha-atrasada', { createdAt: new Date('2020-03-01T00:00:00Z') })
    await crear('digital', { metodoPago: 'NEQUI' })
    await crear('nomina', { categoria: 'NOMINA' })
    await crear('personal', { esPagoPersonal: true })
    await crear('comision-legacy', { categoria: 'Comisiones' })
    await crear('reversion', { descripcion: 'Reversión nómina anulada - evidencia', monto: -100 })
    await crear('cero', { monto: 0 })
    await crear('anulado', { anuladoAt: new Date(), montoAntesAnular: 20 })
    const { plan, excluidos } = await censar()
    expect(plan.gastos.map(g => g.id)).toEqual([prefijo + 'antiguo'])
    expect(plan.fuentePO).toBe(FUENTE_EFECTIVO_HISTORICO)
    expect(excluidos.MEDIO_DECLARADO).toBe(1)
    expect(excluidos.OTRO_MODULO).toBe(3)
    expect(excluidos.SIN_DESEMBOLSO_POSITIVO).toBe(2)
    expect(excluidos.ANULADO).toBe(1)
    expect(await testPrisma.historial.count({ where: { registroId: { startsWith: prefijo } } })).toBe(0)
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: prefijo + 'antiguo' } })).metodoPago).toBeNull()
  })

  it('por defecto comprueba sin escrituras; no fabrica una autorización', async () => {
    await crear('solo-leer')
    const { plan } = await censar()
    expect(await conciliarGastosHistoricos(testPrisma, plan, { conexion, usuarioId: actorId })).toMatchObject({ aplicados: 0, soloValidar: true, previstos: 1 })
    await expect(conciliarGastosHistoricos(testPrisma, plan, { conexion, usuarioId: actorId, soloValidar: false })).rejects.toThrow('referencia de autorización')
    expect(await buscarAuditoria('solo-leer')).toHaveLength(0)
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: prefijo + 'solo-leer' } })).version).toBe(0)
  })

  it('completa solo el medio; conserva importes, fecha, creador, identidad y snapshot cerrado', async () => {
    const antes = await crear('cerrado', { altaId: '6695266f-fde3-42b9-a327-00ff00276a1b', altaHuella: 'comando-original' })
    const cierre = await testPrisma.cierreDia.create({ data: {
      id: prefijo + 'cierre', fecha: startOfDayInBogota('2020-01-20'), cerradoPor: actorId,
      gastos: '12345.67', netoCaja: '37654.33', reporte: { evidenciaOriginal: true, gastos: '12345.67' },
    } })
    const { plan } = await censar()
    expect(await conciliarGastosHistoricos(testPrisma, plan, opciones())).toMatchObject({ aplicados: 1, yaAplicados: 0 })
    const despues = await testPrisma.gasto.findUniqueOrThrow({ where: { id: antes.id } })
    expect(despues).toMatchObject({ metodoPago: 'EFECTIVO', version: 1, createdById: antes.createdById,
      fecha: antes.fecha, createdAt: antes.createdAt, altaId: antes.altaId, altaHuella: antes.altaHuella,
      monto: antes.monto, descripcion: antes.descripcion, anuladoAt: null })
    expect(await testPrisma.cierreDia.findUniqueOrThrow({ where: { id: cierre.id } })).toEqual(cierre)
    const eventos = await buscarAuditoria('cerrado')
    expect(eventos).toHaveLength(1)
    expect(eventos[0].usuarioId).toBe(actorId)
    expect(JSON.parse(eventos[0].datos)).toMatchObject({ fuentePO: FUENTE_EFECTIVO_HISTORICO,
      antes: { metodoPago: null, version: 0 }, despues: { metodoPago: 'EFECTIVO', version: 1 }, preservado: { monto: '12345.67' } })
    const previo = resumirGastosPorMedio([{ ...antes, origen: 'GASTOS' }])
    const actual = resumirGastosPorMedio([{ ...despues, origen: 'GASTOS' }])
    expect(actual.totalGastos).toBe(previo.totalGastos)
    expect(actual.gastosCajaCalculados).toBe(previo.gastosCajaCalculados)
    expect(actual.gastosSinMedioOperativos).toBe(0)
  })

  it('no incluye altas creadas después del censo aunque se registren con fecha antigua', async () => {
    await crear('previo')
    const { plan } = await censar()
    await crear('agregado-despues', { createdAt: new Date('2020-01-22T00:00:00Z') })
    await conciliarGastosHistoricos(testPrisma, plan, opciones())
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: prefijo + 'agregado-despues' } })).metodoPago).toBeNull()
  })

  it('repetir o ejecutar dos veces simultáneamente no duplica clasificación ni auditoría', async () => {
    await crear('repetido')
    const { plan } = await censar()
    const resultados = await Promise.all([conciliarGastosHistoricos(testPrisma, plan, opciones()), conciliarGastosHistoricos(testPrisma, plan, opciones())])
    expect(resultados.map(r => r.aplicados).sort()).toEqual([0, 1])
    expect(await buscarAuditoria('repetido')).toHaveLength(1)
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: prefijo + 'repetido' } })).version).toBe(1)
  })

  it('un reintento antiguo no restaura una corrección posterior', async () => {
    const gasto = await crear('corregido-despues')
    const { plan } = await censar()
    await conciliarGastosHistoricos(testPrisma, plan, opciones())
    await testPrisma.gasto.update({ where: { id: gasto.id }, data: { metodoPago: 'NEQUI', version: { increment: 1 } } })
    expect(await conciliarGastosHistoricos(testPrisma, plan, opciones())).toMatchObject({ aplicados: 0, yaAplicados: 1, modificadosDespues: 1 })
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: gasto.id } })).metodoPago).toBe('NEQUI')
    expect(await buscarAuditoria('corregido-despues')).toHaveLength(1)
  })

  it('si otro registro cambió, revierte toda la tanda, incluida la auditoría del primero', async () => {
    await crear('a-valido')
    const cambiado = await crear('z-cambiado')
    const { plan } = await censar()
    // Escritura fuera del editor que no incrementó versión: la huella también la detecta.
    await testPrisma.gasto.update({ where: { id: cambiado.id }, data: { notas: 'Se revisó después del censo' } })
    await expect(conciliarGastosHistoricos(testPrisma, plan, opciones())).rejects.toThrow('cambió desde el censo')
    expect((await testPrisma.gasto.findUniqueOrThrow({ where: { id: prefijo + 'a-valido' } })).metodoPago).toBeNull()
    expect(await buscarAuditoria('a-valido')).toHaveLength(0)
  })

  it('rechaza otro destino, IDs repetidos y responsables no administradores', async () => {
    await crear('protegido')
    const { plan } = await censar()
    await expect(conciliarGastosHistoricos(testPrisma, plan, { ...opciones(), conexion: 'a'.repeat(64) })).rejects.toThrow('otra conexión')
    await expect(conciliarGastosHistoricos(testPrisma, { ...plan, gastos: [...plan.gastos, ...plan.gastos] }, opciones())).rejects.toThrow('repite un ID')
    const contador = await testPrisma.user.findUniqueOrThrow({ where: { username: 'contador' } })
    await expect(conciliarGastosHistoricos(testPrisma, plan, { ...opciones(), usuarioId: contador.id })).rejects.toThrow('administrador activo')
    expect(await buscarAuditoria('protegido')).toHaveLength(0)
  })

  it('CLI de solo lectura genera un archivo privado y rechaza la lista alterada o sin autorización', async () => {
    const gasto = await crear('cli')
    const carpeta = mkdtempSync(join(tmpdir(), 'bambu-755-prueba-'))
    const archivo = join(carpeta, 'plan.json')
    const ejecutar = (args: string[]) => spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/conciliar-gastos-historicos-755.ts', ...args], {
      cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: 30000,
    })
    try {
      const censo = ejecutar(['--plan', '--corte', corte, '--out', archivo])
      expect(censo.status).toBe(0)
      const { sha256 } = JSON.parse(censo.stdout.trim()) as { sha256: string }
      expect(statSync(archivo).mode & 0o777).toBe(0o600)
      expect(readFileSync(archivo, 'utf8')).toContain(gasto.id)
      expect(readFileSync(archivo, 'utf8')).not.toContain(gasto.descripcion)
      expect(censo.stdout).not.toContain(process.env.DATABASE_URL)
      expect(ejecutar(['--check', archivo, '--sha256', sha256, '--actor', actorId]).status).toBe(0)
      expect(ejecutar(['--apply', archivo, '--sha256', sha256, '--actor', actorId]).status).toBe(1)
      const aplicado = ejecutar(['--apply', archivo, '--sha256', sha256, '--actor', actorId, '--autorizacion', 'SINTETICA-755'])
      expect(aplicado.status).toBe(0)
      expect(JSON.parse(aplicado.stdout).aplicados).toBe(1)
      appendFileSync(archivo, ' ')
      expect(ejecutar(['--apply', archivo, '--sha256', sha256, '--actor', actorId, '--autorizacion', 'SINTETICA-755']).status).toBe(1)
      expect(await buscarAuditoria('cli')).toHaveLength(1)
    } finally { rmSync(carpeta, { recursive: true }) }
  })

  it('CLI ofrece ayuda sin conexión y rechaza escribir el censo dentro del repositorio', async () => {
    const ejecutar = (args: string[], env = process.env) => spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/conciliar-gastos-historicos-755.ts', ...args], {
      cwd: process.cwd(), env, encoding: 'utf8', timeout: 30000,
    })
    expect(ejecutar(['--help'], { ...process.env, DATABASE_URL: '', DIRECT_URL: '' }).status).toBe(0)
    const resultado = ejecutar(['--plan', '--corte', corte, '--out', '.qa/no-escribir-plan-privado.json'])
    expect(resultado.status).toBe(1)
    expect(resultado.stderr).toContain('fuera del repositorio')
    const otro = mkdtempSync(join(tmpdir(), 'bambu-755-checkout-'))
    try {
      writeFileSync(join(otro, '.git'), 'gitdir: referencia-sintetica')
      mkdirSync(join(otro, 'subcarpeta'))
      const destino = join(otro, 'subcarpeta', 'privado.json')
      expect(ejecutar(['--plan', '--corte', corte, '--out', destino]).status).toBe(1)
      expect(existsSync(destino)).toBe(false)
    } finally { rmSync(otro, { recursive: true }) }
  })
})
