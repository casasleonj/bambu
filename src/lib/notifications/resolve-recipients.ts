import { prisma } from '@/lib/prisma'
import type { NotificationEventType } from './event-types'
import { esSolicitudCredito, rolOficinaSolicitudCredito, ROLES_OFICINA_SOLICITUD_CREDITO } from './credito-destinatarios'

/**
 * Resuelve los userIds que deben recibir push para un tipo de evento,
 * según la NotificationRule configurada (roles + usuarios específicos).
 *
 * Sin regla, regla deshabilitada, o regla vacía → [] (no-op seguro).
 * Nunca lanza — el caller (notifyEvent) decide qué hacer con errores.
 */
export async function resolveRecipients(eventType: NotificationEventType): Promise<string[]> {
  const rule = await prisma.notificationRule.findUnique({
    where: { eventType },
    include: {
      targetUsers: {
        select: { user: { select: { id: true, activo: true } } },
      },
    },
  })

  if (!rule || !rule.enabled) return []

  // F2: SOLICITADA se dirige únicamente a autorizadores elegibles.
  // Una regla guardada anteriormente no es permiso: consultar rol y grant
  // actuales de cada destinatario, incluidos IDs explícitos. No tocar las
  // preferencias almacenadas ni modificar el alcance de otros eventos.
  if (esSolicitudCredito(eventType)) {
    const roles = rule.roles.filter(rolOficinaSolicitudCredito)
    const ids = rule.targetUsers.map(t => t.user.id)
    if (!roles.length && !ids.length) return []
    const elegibles = await prisma.user.findMany({
      where: {
        activo: true,
        rol: { in: [...ROLES_OFICINA_SOLICITUD_CREDITO] },
        puedeAutorizarExcepcionCredito: true,
        OR: [
          ...(roles.length ? [{ rol: { in: roles } }] : []),
          ...(ids.length ? [{ id: { in: ids } }] : []),
        ],
      },
      select: { id: true },
    })
    return Array.from(new Set(elegibles.map(u => u.id)))
  }

  const roleUserIds =
    rule.roles.length > 0
      ? (
          await prisma.user.findMany({
            where: { rol: { in: rule.roles }, activo: true },
            select: { id: true },
          })
        ).map((u) => u.id)
      : []

  const explicitUserIds = rule.targetUsers
    .map((t) => t.user)
    .filter((u) => u.activo)
    .map((u) => u.id)

  return Array.from(new Set([...roleUserIds, ...explicitUserIds]))
}
