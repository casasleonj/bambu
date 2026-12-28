import type { NotificationEventType } from './event-types'

/** El flujo de solicitudes pendientes admite ADMIN/ASISTENTE y exige el
 * permiso individual. Contador tiene Pedidos pero no acceso a ese endpoint;
 * repartidor no es oficina. No asignamos permisos por configurar un push. */
export const ROLES_OFICINA_SOLICITUD_CREDITO = ['ADMIN', 'ASISTENTE'] as const

export function esSolicitudCredito(eventType: NotificationEventType): boolean {
  return eventType === 'EXCEPCION_CREDITO_SOLICITADA'
}

export function rolOficinaSolicitudCredito(rol: string): rol is (typeof ROLES_OFICINA_SOLICITUD_CREDITO)[number] {
  return ROLES_OFICINA_SOLICITUD_CREDITO.some(r => r === rol)
}

export function usuarioElegibleSolicitudCredito(usuario: { rol: string; puedeAutorizarExcepcionCredito?: boolean }): boolean {
  return rolOficinaSolicitudCredito(usuario.rol) && usuario.puedeAutorizarExcepcionCredito === true
}
