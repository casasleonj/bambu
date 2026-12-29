import type { Prisma } from '@prisma/client'
import { logAudit } from '@/lib/audit'
import { isLoginCapableRole } from '@/lib/session-limits'
import { esUsuarioSistema } from '@/lib/usuario-sistema'
import { trabajadorAptoReparto, WHERE_TRABAJADOR_REPARTO } from '@/lib/trabajador-reparto'

export const TRABAJADOR_VINCULO_SELECT = { id: true, nombre: true, rol: true, activo: true, usaMoto: true, capacidadKg: true } as const

type PoliticaVinculo = {
  usuarioId: string
  usuario: { activo: boolean; rol: string; username: string }
  trabajador: { activo: boolean; usaMoto: boolean; capacidadKg: number; userId: string | null }
  usuarioTieneTrabajador: boolean
  embarqueActivo: boolean
}

/** Fase 1: exclusivamente vínculo inicial. Nunca mueve un vínculo existente, ni supone vacía una cola local. */
export function resolverVinculoInicial(p: PoliticaVinculo) {
  if (p.trabajador.userId === p.usuarioId) return 'YA_VINCULADO'
  if (p.usuarioTieneTrabajador) return 'USUARIO_OCUPADO'
  if (p.trabajador.userId !== null) return 'TRABAJADOR_OCUPADO'
  if (!p.usuario.activo || !isLoginCapableRole(p.usuario.rol) || esUsuarioSistema(p.usuario.username)) return 'USUARIO_NO_ELEGIBLE'
  if (!p.trabajador.activo) return 'TRABAJADOR_INACTIVO'
  if (p.usuario.rol === 'REPARTIDOR' && !p.trabajador.usaMoto) return 'REPARTIDOR_SIN_MOTO'
  if (p.usuario.rol === 'REPARTIDOR' && !trabajadorAptoReparto(p.trabajador)) return 'REPARTIDOR_NO_ELEGIBLE'
  if (p.embarqueActivo) return 'EMBARQUE_ACTIVO'
  return 'VINCULAR'
}

type Resultado = ReturnType<typeof resolverVinculoInicial>
const MENSAJES: Record<Exclude<Resultado, 'VINCULAR' | 'YA_VINCULADO'>, string> = {
  USUARIO_OCUPADO: 'Este usuario ya está vinculado a otro trabajador. No se permiten reasignaciones.',
  TRABAJADOR_OCUPADO: 'Este trabajador ya está vinculado a otro usuario. Actualiza la lista y elige otro.',
  USUARIO_NO_ELEGIBLE: 'El usuario debe estar activo y poder iniciar sesión.',
  TRABAJADOR_INACTIVO: 'El trabajador debe estar activo.',
  REPARTIDOR_SIN_MOTO: 'Para vincular una cuenta de reparto, el trabajador debe estar habilitado para moto.',
  REPARTIDOR_NO_ELEGIBLE: 'Configura una capacidad válida de la moto en Trabajadores antes de vincular la cuenta de reparto.',
  EMBARQUE_ACTIVO: 'El trabajador tiene un embarque activo. Vincula la cuenta después de conciliarlo.',
}

export class VinculoTrabajadorError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

/** Bloqueo en orden fijo (User → Trabajador). Los otros editores de trabajador usan FOR UPDATE.
 * La unicidad de Trabajador.userId y actualización condicional son defensas adicionales.
 * El actor viene de requireAuth/ADMIN de las tres entradas, nunca del cuerpo del cliente.
 */
export async function vincularUsuarioTrabajador(
  tx: Prisma.TransactionClient,
  { usuarioId, trabajadorId, actorId }: { usuarioId: string; trabajadorId: string; actorId: string },
) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${usuarioId} FOR UPDATE`
  const usuario = await tx.user.findUnique({ where: { id: usuarioId }, select: { activo: true, rol: true, username: true } })
  if (!usuario) throw new VinculoTrabajadorError(404, 'USUARIO_NO_ENCONTRADO', 'Usuario no encontrado.')
  await tx.$queryRaw`SELECT id FROM "Trabajador" WHERE id = ${trabajadorId} FOR UPDATE`
  const trabajador = await tx.trabajador.findUnique({ where: { id: trabajadorId }, select: { userId: true, activo: true, usaMoto: true, capacidadKg: true } })
  if (!trabajador) throw new VinculoTrabajadorError(404, 'TRABAJADOR_NO_ENCONTRADO', 'Trabajador no encontrado.')
  const existente = await tx.trabajador.findUnique({ where: { userId: usuarioId }, select: { id: true } })
  const misionActiva = await tx.embarque.findFirst({ where: { trabajadorId, estado: { in: ['ABIERTO', 'EN_RUTA'] } }, select: { id: true } })
  const resultado = resolverVinculoInicial({ usuarioId, usuario, trabajador, usuarioTieneTrabajador: existente !== null, embarqueActivo: misionActiva !== null })
  if (resultado === 'YA_VINCULADO') return { cambiado: false }
  if (resultado !== 'VINCULAR') throw new VinculoTrabajadorError(409, resultado, MENSAJES[resultado])
  try {
    const escrito = await tx.trabajador.updateMany({
      where: { id: trabajadorId, userId: null, activo: true, ...(usuario.rol === 'REPARTIDOR' ? WHERE_TRABAJADOR_REPARTO : {}) },
      data: { userId: usuarioId },
    })
    if (escrito.count !== 1) throw new VinculoTrabajadorError(409, 'VINCULO_CONFLICTO', 'El trabajador cambió. Actualiza la lista y vuelve a intentar.')
  } catch (error) {
    // Defensa para otro escritor no coordinado. La transacción queda abortada; nunca se reintenta como éxito.
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      throw new VinculoTrabajadorError(409, 'VINCULO_CONFLICTO', 'El vínculo cambió. Actualiza la lista y vuelve a intentar.')
    }
    throw error
  }
  // La sesión identifica la cuenta, no el trabajador. La autoridad de Mi Ruta y las mutaciones de embarque
  // resuelven userId/ownership en servidor; este alta no intercambia identidades ni permisos.
  await logAudit({ entidad: 'Trabajador', registroId: trabajadorId, accion: 'UPDATE', usuarioId: actorId,
    datos: { accion: 'VINCULO_USUARIO_INICIAL', antes: { usuarioId: null }, despues: { usuarioId } },
  }, tx)
  return { cambiado: true }
}

/** Un cambio de rol explícito no mueve el vínculo. Con una misión activa no cambia
 * la autoridad de reparto a mitad de operación; tampoco habilita un perfil no elegible. */
export async function validarCambioRolConVinculo(tx: Prisma.TransactionClient, usuarioId: string, anterior: string, siguiente: string) {
  if (anterior === siguiente || (anterior !== 'REPARTIDOR' && siguiente !== 'REPARTIDOR')) return
  // User ya está bloqueado por la actualización optimista de su rol.
  const [trabajador] = await tx.$queryRaw<Array<{ id: string; activo: boolean; usaMoto: boolean; capacidadKg: number }>>`
    SELECT id, activo, "usaMoto", "capacidadKg" FROM "Trabajador" WHERE "userId" = ${usuarioId} FOR UPDATE
  `
  if (!trabajador) return // una cuenta sin vínculo conserva el aviso, no se asigna automáticamente
  if (siguiente === 'REPARTIDOR' && !trabajadorAptoReparto(trabajador)) {
    throw new VinculoTrabajadorError(409, 'REPARTIDOR_NO_ELEGIBLE', 'El trabajador vinculado debe estar activo, habilitado para moto y tener capacidad válida para usar el rol Repartidor.')
  }
  const misionActiva = await tx.embarque.findFirst({ where: { trabajadorId: trabajador.id, estado: { in: ['ABIERTO', 'EN_RUTA'] } }, select: { id: true } })
  if (misionActiva) {
    throw new VinculoTrabajadorError(409, 'EMBARQUE_ACTIVO', 'El trabajador tiene un embarque activo. Cambia el rol de acceso después de conciliarlo.')
  }
}
