import { describe, expect, it } from 'vitest'
import { identidadConexionGastos, PlanGastosHistoricosSchema, FUENTE_EFECTIVO_HISTORICO } from '@/lib/gastos-historicos-755'

describe('#755 identidad de planes privados', () => {
  it('distingue proyectos que comparten pooler, puerto y base', () => {
    const primero = identidadConexionGastos('postgresql://app_write.proyecto_a:secreto@pooler.example:6543/postgres')
    const segundo = identidadConexionGastos('postgresql://app_write.proyecto_b:secreto@pooler.example:6543/postgres')
    expect(primero).not.toBe(segundo)
    expect(primero).toMatch(/^[a-f0-9]{64}$/)
    expect(primero).not.toContain('proyecto_a')
  })

  it('rotar la contraseña no cambia el destino; cambiar esquema sí', () => {
    const destino = identidadConexionGastos('postgresql://app_write.proyecto:anterior@pooler.example:6543/postgres')
    expect(identidadConexionGastos('postgresql://app_write.proyecto:nueva@pooler.example:6543/postgres')).toBe(destino)
    expect(identidadConexionGastos('postgresql://app_write.proyecto:nueva@pooler.example:6543/postgres?schema=otra')).not.toBe(destino)
  })

  it('un censo preliminar o con registros posteriores al corte no se puede aplicar como plan', () => {
    expect(PlanGastosHistoricosSchema.safeParse({ tipo: 'CENSO_PRELIMINAR_SOLO_LECTURA_NO_APLICABLE', candidatos: [] }).success).toBe(false)
    expect(PlanGastosHistoricosSchema.safeParse({
      formato: 'gastos-755-v1', fuentePO: FUENTE_EFECTIVO_HISTORICO, conexion: 'a'.repeat(64),
      corteCreacion: '2020-01-01T00:00:00Z', generadoEn: '2020-02-01T00:00:00Z',
      gastos: [{ id: 'posterior', version: 0, fecha: '2019-01-01T00:00:00Z', createdAt: '2020-01-02T00:00:00Z', huella: 'b'.repeat(64) }],
    }).success).toBe(false)
  })
})
