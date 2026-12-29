import { auth } from "./auth";
import type { Session } from "next-auth";
import { prisma } from "./prisma";
import { PRIVILEGED_READ_ROLES, type Role } from "./constants";
import { apiError } from "./api-response";
import { userCan, type Permission } from "./permissions";
import { isSessionUnavailable, sessionUnavailableResponse } from './session-status';

async function resolveSession(existing?: Session | null): Promise<Session | null | Response> {
  try {
    const session = existing || await auth();
    return session?.authStatus === 'unavailable' ? sessionUnavailableResponse() : session;
  } catch (error) {
    if (isSessionUnavailable(error)) return sessionUnavailableResponse();
    throw error;
  }
}

export async function requireAuth() {
  const session = await resolveSession();
  if (session instanceof Response) return session;
  // FIX C-9 (defensa en profundidad): validar session?.user?.id, no solo
  // `!session`. El callback session() de src/lib/auth.ts devuelve un objeto
  // Session con session.user poblado por los defaults de NextAuth (name,
  // email, image) incluso cuando token.sub es undefined — caso de una
  // sesión revocada/invalidada a mitad de vuelo (auth.ts:201/215). `!session`
  // NUNCA es true en ese caso, así que el guard dejaba pasar la request con
  // session.user.id === undefined. src/proxy.ts:109 y src/lib/auth-guard.ts:17
  // ya usan este patrón; estos 4 guards de API eran los únicos sin él.
  if (!session?.user?.id) {
    return apiError("No autorizado", 401);
  }

  // FIX F1.8 (H-10): bloquear APIs cuando mustChangePassword es true.
  // Antes: el proxy.ts (página routes) redirigía a /cambiar-contrasena,
  // pero las APIs (request a /api/*) NO chequeaban este flag. Un usuario
  // con sesión cuya contraseña debe cambiarse podía seguir hit-eando
  // cualquier API con su sesión actual hasta que explícitamente cambiara
  // la contraseña.
  //
  // Ahora: cualquier API que use requireAuth/requireRole/etc. retorna 403
  // si mustChangePassword es true, forzando al usuario a cambiar la
  // contraseña antes de poder usar el sistema.
  //
  // La UNICA excepción es el propio endpoint de cambio de contraseña
  // (force-password-change), que NO debe requerir este check.
  // Para excluir endpoints, usar requireAuthWithoutMustChangePassword().
  if (session.user?.mustChangePassword) {
    return apiError(
      "Debe cambiar su contraseña antes de continuar",
      403,
    );
  }

  return session;
}

/**
 * Variante de requireAuth que NO bloquea por mustChangePassword.
 * Usar solo en endpoints que DEBEN ser accesibles cuando el usuario
 * aún no ha cambiado su contraseña, ej. /api/auth/force-password-change
 * y /api/auth/profile (para que pueda cambiar otros datos de su perfil).
 */
export async function requireAuthWithoutMustChangePassword() {
  const session = await resolveSession();
  if (session instanceof Response) return session;
  if (!session?.user?.id) {
    return apiError("No autorizado", 401);
  }
  return session;
}

/**
 * Check if the current user has one of the allowed roles.
 * Accepts either a single role string or an array of allowed roles.
 * Optionally accepts an existing session to avoid calling auth() twice.
 * Returns the session if authorized, or a 403 Response if not.
 */
export async function requireRole(role: Role | Role[], existingSession?: Session | null) {
  const session = await resolveSession(existingSession);
  if (session instanceof Response) return session;
  if (!session?.user?.id) {
    return apiError("No autorizado", 401);
  }

  const userRole = (session.user as { role?: string } | undefined)?.role;
  const allowed = Array.isArray(role) ? role : [role];

  if (!userRole || !allowed.includes(userRole as Role)) {
    return apiError("No tiene permisos para esta acción", 403);
  }

  return session;
}

/**
 * Check if the current user has a specific permission.
 * Uses the centralized permission matrix from permissions.ts.
 * Optionally accepts an existing session to avoid calling auth() twice.
 * Returns the session if authorized, or a 403 Response if not.
 */
export async function requirePermission(permission: Permission, existingSession?: Session | null) {
  const session = await resolveSession(existingSession);
  if (session instanceof Response) return session;
  if (!session?.user?.id) {
    return apiError("No autorizado", 401);
  }

  const userRole = (session.user as { role?: Role } | undefined)?.role;

  if (!userCan(userRole, permission)) {
    return apiError("No tiene permisos para esta acci\u00f3n", 403);
  }

  return session;
}

/**
 * Verify that the user has permission to access a specific resource.
 * ADMIN and CONTADOR can access all resources.
 * ASISTENTE can access all embarques and pedidos (operational role).
 * REPARTIDOR can only access their own embarques and associated pedidos.
 */
export async function requireOwnership(
  entity: 'embarque' | 'pedido',
  resourceId: string,
  user: { id: string; role?: string }
): Promise<boolean> {
  // Privileged READ roles can read any resource (CONTADOR for accounting, ADMIN for full access)
  // FIX MEDIUM (C-BIZ-4): Renamed for clarity. Note: write operations are still
  // blocked at the route handler level via requireRole([ADMIN, ASISTENTE]).
  if (PRIVILEGED_READ_ROLES.includes(user.role as Role)) return true;

  // ASISTENTE puede gestionar todos los embarques y pedidos (rol operativo).
  // FIX (hallazgo antifraude 2026-09-06, revisión ALS/Plan Técnico UX de
  // Pedidos): faltaba el equivalente para `pedido` — sin esta línea,
  // ASISTENTE recibía 403 de `requireOwnership` en CUALQUIER
  // GET/PUT /api/pedidos/[id] (la comprobación de fallback exige que el
  // usuario sea el `Trabajador` dueño del embarque del pedido, lo cual
  // nunca es cierto para un ASISTENTE), pese a que la UI de `/pedidos`
  // permite editar pedidos para ese rol sin distinción.
  if (user.role === 'ASISTENTE' && (entity === 'embarque' || entity === 'pedido')) return true;

  if (user.role !== 'REPARTIDOR' || !user.id) return false;

  if (entity === 'embarque') {
    // Find the trabajador linked to this user, then check if it matches the embarque's trabajador
    const embarque = await prisma.embarque.findUnique({
      where: { id: resourceId },
      select: { trabajador: { select: { userId: true, activo: true } } },
    });
    return embarque?.trabajador?.activo === true && embarque.trabajador.userId === user.id;
  }

  if (entity === 'pedido') {
    // A repartidor can see a pedido if it's assigned to one of their embarques
    const pedido = await prisma.pedido.findUnique({
      where: { id: resourceId },
      select: { embarque: { select: { trabajador: { select: { userId: true, activo: true } } } } },
    });
    return pedido?.embarque?.trabajador?.activo === true && pedido.embarque.trabajador.userId === user.id;
  }

  return false;
}
