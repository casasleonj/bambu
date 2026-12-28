import type { Role } from './constants'
import { ROLES } from './constants'

export type Permission =
  | 'view:dashboard'
  | 'view:clientes'
  | 'view:pedidos'
  | 'view:productos'
  | 'view:casos'
  | 'view:produccion'
  | 'view:insumos'
  | 'view:embarques'
  | 'view:rutas'
  | 'view:repartidor'
  | 'view:facturas'
  | 'view:cierre'
  | 'view:gastos'
  | 'view:compras'
  | 'view:nomina'
  | 'view:reportes'
  | 'view:trabajadores'
  | 'view:proveedores'
  | 'view:usuarios'
  | 'view:configuracion'
  | 'view:mi-perfil'
  | 'view:deudas'
  | 'view:recurrentes'
  | 'view:resumen-facturas'
  // ADR-CORRECCION-MONETARIA-001 D.5: sección "Cartera" (lista de abonos,
  // historial por cliente, centro de corrección). Solo ADMIN + CONTADOR.
  | 'view:cartera'

const ALL_PERMISSIONS: Permission[] = [
  'view:dashboard', 'view:clientes', 'view:pedidos', 'view:productos',
  'view:casos', 'view:produccion', 'view:insumos', 'view:embarques',
  'view:rutas', 'view:repartidor', 'view:facturas', 'view:cierre',
  'view:gastos', 'view:compras', 'view:nomina', 'view:reportes',
  'view:trabajadores', 'view:proveedores', 'view:usuarios',
  'view:configuracion', 'view:mi-perfil', 'view:deudas',
  'view:recurrentes', 'view:resumen-facturas', 'view:cartera',
]

const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  [ROLES.ADMIN]: ALL_PERMISSIONS,
  [ROLES.ASISTENTE]: [
    'view:dashboard', 'view:clientes', 'view:pedidos',
    'view:casos', 'view:produccion', 'view:insumos', 'view:embarques',
    'view:rutas', 'view:facturas', 'view:gastos', 'view:mi-perfil',
    'view:recurrentes',
    // #758: el resumen consolidado de facturas usa la misma regla de lectura que
    // /facturas (#556): ASISTENTE también lo consulta; el endpoint lo valida.
    'view:resumen-facturas',
    // #566: ve la deuda pendiente de cada trabajador (solo lectura; ver /api/trabajadores/deudas-resumen).
    'view:trabajadores',
  ],
  [ROLES.CONTADOR]: [
    'view:dashboard', 'view:clientes', 'view:pedidos', 'view:productos',
    'view:casos', 'view:insumos', 'view:embarques', 'view:rutas',
    'view:facturas', 'view:cierre', 'view:gastos', 'view:compras',
    'view:nomina', 'view:reportes', 'view:trabajadores', 'view:proveedores',
    'view:configuracion', 'view:mi-perfil', 'view:deudas',
    'view:recurrentes', 'view:resumen-facturas', 'view:cartera',
  ],
  // REPARTIDOR is restricted to the delivery view + their profile.
  // Per BLOQUEAR_PRECIOS_REPARTIDOR = Opción C: "ningún precio en ningún lado",
  // we don't grant access to pages that send raw prices (/dashboard, /pedidos,
  // /embarques, /rutas) — the proxy redirects to /repartidor if attempted.
  // If admin later wants to expose a price-free view of these pages, build a
  // dedicated route (e.g. /mis-pedidos) rather than re-granting access here.
  [ROLES.REPARTIDOR]: [
    'view:repartidor', 'view:mi-perfil',
  ],
  [ROLES.SELLADOR]: [
    'view:dashboard', 'view:produccion', 'view:mi-perfil',
  ],
}

export function userCan(role: Role | undefined, permission: Permission): boolean {
  if (!role) return false
  const perms = ROLE_PERMISSIONS[role]
  if (!perms) return false
  return perms.includes(permission)
}

/** Importes agregados nuevos en Embarques: mismos roles privilegiados de
 * MoneyDisplay. No amplía acceso ni altera el flujo de conciliación existente. */
export function canVerImportesEmbarque(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.CONTADOR
}

/**
 * ¿Puede el rol crear pedidos? Misma regla que `POST /api/pedidos`
 * (ADMIN o ASISTENTE). La UI la usa para no ofrecer lo que el servidor va a
 * rechazar con 403 (B-17, #434). El servidor sigue siendo la autoridad.
 */
export function canCreatePedidos(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.ASISTENTE
}

/**
 * ¿Puede el rol editar un pedido? Misma regla que `PUT /api/pedidos/[id]` (ADMIN o ASISTENTE). La UI
 * la usa para no ofrecer «Editar» a quien el servidor va a rechazar con 403 (#1217). No da ni quita
 * permisos: el servidor sigue siendo la autoridad.
 */
export function canEditPedidos(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.ASISTENTE
}

/**
 * Lectura de facturas (#556, decisión del PO 2026-11-01): ADMIN, CONTADOR y ASISTENTE. Misma regla que
 * GET /api/facturas, /api/facturas/[id] y /api/facturas/buscar. Crear o modificar sigue siendo ADMIN/CONTADOR.
 */
/**
 * Compartir el resumen consolidado de facturas con el cliente por WhatsApp (#845,
 * decisión delegada por el PO): ADMIN y ASISTENTE. CONTADOR consulta pero no lo envía.
 * No es una barrera de datos (el contador puede imprimir a PDF); el endpoint la aplica igual.
 */
export function canCompartirResumenFacturas(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.ASISTENTE
}

/**
 * #444 (épica #447): ver y resolver los casos que deja el cierre (sobrantes y faltantes).
 * Misma regla que GET /api/responsabilidades y POST /api/responsabilidades/[id]/resolver.
 */
export function canRevisarCasos(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.ASISTENTE
}

export function canReadFacturas(role: string | null | undefined): boolean {
  return role === ROLES.ADMIN || role === ROLES.CONTADOR || role === ROLES.ASISTENTE
}

export function getUserPermissions(role: Role | undefined): Permission[] {
  if (!role) return []
  return ROLE_PERMISSIONS[role] || []
}

const ROUTE_PERMISSION_MAP: Record<string, Permission> = {
  '/dashboard': 'view:dashboard',
  '/clientes': 'view:clientes',
  '/pedidos': 'view:pedidos',
  '/productos': 'view:productos',
  '/casos': 'view:casos',
  '/produccion': 'view:produccion',
  '/insumos': 'view:insumos',
  '/embarques': 'view:embarques',
  '/rutas': 'view:rutas',
  '/repartidor': 'view:repartidor',
  '/facturas': 'view:facturas',
  '/facturacion': 'view:facturas',
  '/cierre': 'view:cierre',
  '/gastos': 'view:gastos',
  '/compras': 'view:compras',
  '/nomina': 'view:nomina',
  '/reportes': 'view:reportes',
  '/trabajadores': 'view:trabajadores',
  '/proveedores': 'view:proveedores',
  '/admin': 'view:usuarios',
  '/admin/usuarios': 'view:usuarios',
  '/configuracion': 'view:configuracion',
  '/mi-perfil': 'view:mi-perfil',
  '/cambiar-contrasena': 'view:mi-perfil',
  '/deudas': 'view:deudas',
  '/recurrentes': 'view:recurrentes',
  '/resumen-facturas': 'view:resumen-facturas',
  // ADR-CORRECCION-MONETARIA-001 D.5 — la página llega en g2.4; el mapeo va acá
  // desde ya para que el proxy NUNCA sirva /cartera sin permiso.
  '/cartera': 'view:cartera',
  // NOTA: /pagos-confirmar (ADR-PAGO-REPORTADO-CONFIRMADO-001 §3) NO va acá a
  // propósito: el confirmador es "una persona concreta, no un rol"
  // (Config.USUARIO_CONFIRMA_PAGOS puede ser cualquier userId, p.ej. un
  // ASISTENTE). El endpoint y la página validan `userId === USUARIO_CONFIRMA_PAGOS`
  // directamente; gatear por rol acá dejaría fuera al confirmador real.
}

export function getRoutePermission(pathname: string): Permission | null {
  const normalized = pathname.split('?')[0].split('#')[0]

  if (ROUTE_PERMISSION_MAP[normalized]) {
    return ROUTE_PERMISSION_MAP[normalized]
  }

  for (const [route, permission] of Object.entries(ROUTE_PERMISSION_MAP)) {
    if (route !== '/' && normalized.startsWith(route + '/')) {
      return permission
    }
  }

  return null
}

export function isRouteAllowed(pathname: string, role: Role | undefined): boolean {
  const permission = getRoutePermission(pathname)
  if (!permission) return true
  return userCan(role, permission)
}

export function getRedirectForRole(role: Role | undefined): string {
  switch (role) {
    case ROLES.REPARTIDOR:
      return '/repartidor'
    case ROLES.CONTADOR:
      return '/reportes'
    default:
      return '/dashboard'
  }
}
