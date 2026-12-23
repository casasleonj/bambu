/** Ejecutar solo con manifiesto privado revisado. Simula salvo --aplicar. */
import { open, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { ManifestoUnificacionSchema, unificarClientesAdmin } from '../../src/lib/clientes-unificar-admin'
import { publishRealtimeEvent } from '../../src/lib/realtime'

async function main() {
  const [archivo, salida, opcion] = process.argv.slice(2)
  if (!archivo || !salida || (opcion && opcion !== '--aplicar')) throw new Error('Uso: tsx scripts/clientes/unificar-759.ts manifiesto-privado.json salida-privada.json [--aplicar]')
  if (resolve(archivo) === resolve(salida)) throw new Error('La salida no puede sobrescribir el manifiesto.')
  const m = ManifestoUnificacionSchema.parse(JSON.parse(await readFile(archivo, 'utf8')))
  // Verificar salida escribible ANTES de una posible transacción. Ante una
  // respuesta perdida queda la operación que se debe consultar, sin reintento ciego.
  const evidencia = await open(salida, 'wx', 0o600)
  const db = new PrismaClient()
  const guardar = async (valor: unknown) => {
    await evidencia.truncate(0)
    const contenido = Buffer.from(JSON.stringify(valor, null, 2), 'utf8')
    let posicion = 0
    while (posicion < contenido.length) {
      const { bytesWritten } = await evidencia.write(contenido, posicion, contenido.length - posicion, posicion)
      if (!bytesWritten) throw new Error('No se pudo completar la evidencia privada.')
      posicion += bytesWritten
    }
    await evidencia.sync()
  }
  try {
    await guardar({ estado: 'PREPARADO', operacionId: m.operacionId })
    const resultados = await unificarClientesAdmin(db, m, opcion === '--aplicar')
    let avisosIntentados = 0
    if (opcion === '--aplicar') {
      for (const id of new Set(resultados.flatMap(r => [r.origenId, r.destinoId]))) {
        avisosIntentados++
        try { await publishRealtimeEvent('cliente.updated', id) } catch { /* El registro ya se confirmó; no repetir la unión por un aviso. */ }
      }
    }
    await guardar({ fecha: new Date().toISOString(), operacionId: m.operacionId, resultados, avisosIntentados, requiereRefrescarPantallas: opcion === '--aplicar' })
    process.stdout.write(`${resultados.length} pares procesados. Consulta el archivo privado de salida.\n`)
    if (opcion === '--aplicar') process.stdout.write('Actualiza las pantallas abiertas antes de continuar; el aviso en vivo no confirma su recepción.\n')
  } catch (error) {
    await guardar({ estado: 'REQUIERE_COMPROBACION', operacionId: m.operacionId,
      motivo: error instanceof Error ? error.message : 'Resultado desconocido' }).catch(() => undefined)
    throw error
  } finally {
    await db.$disconnect()
    await evidencia.close()
  }
}
main().catch(() => { process.stderr.write('Operación no completada. Consulta la evidencia privada y el registro de la operación antes de reintentar aplicar.\n'); process.exitCode = 1 })
