import { requireAuth, requireRole } from './auth-check'
import { prisma } from './prisma'
import { apiError, apiSuccess } from './api-response'

export async function exigirLecturaConciliacion865() {
  return exigirRolConciliacion865(['ADMIN', 'CONTADOR'])
}

export async function exigirAdminConciliacion865() {
  return exigirRolConciliacion865(['ADMIN'])
}

async function exigirRolConciliacion865(roles: ('ADMIN' | 'CONTADOR')[]) {
  const sesion = await requireAuth()
  if (sesion instanceof Response) return sesion
  const permiso = await requireRole(roles, sesion)
  if (permiso instanceof Response) return permiso
  const actorId = sesion.user?.id
  if (!actorId || !await prisma.user.findFirst({ where: { id: actorId, rol: { in: roles }, activo: true }, select: { id: true } })) {
    return apiError('No tiene permisos para esta acción', 403)
  }
  return actorId
}

export function respuestaPrivada865<T extends object>(data: T, status = 200) {
  const response = apiSuccess(data, status)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

// 3 archivos de hasta 900 KiB por Base64 (3.686.400 bytes), más campos
// acotados. Por debajo del límite 4,5 MB de Vercel Functions.
const MAX_BODY = 4_000_000
export async function leerCuerpoConciliacion865(req: Request): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) throw new Error('CONCILIACION_865_TAMANO')
  if (!req.body) throw new Error('CONCILIACION_865_REQUEST_INVALIDO')
  const lector = req.body.getReader()
  const partes: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await lector.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BODY) {
        await lector.cancel().catch(() => undefined)
        throw new Error('CONCILIACION_865_TAMANO')
      }
      partes.push(value)
    }
    try { return JSON.parse(Buffer.concat(partes).toString('utf8')) }
    catch { throw new Error('CONCILIACION_865_REQUEST_INVALIDO') }
  } finally { lector.releaseLock() }
}

export function errorConciliacion865(err: unknown) {
  const code = err instanceof Error ? err.message : ''
  switch (code) {
    case 'CONCILIACION_865_TAMANO': return apiError('Los soportes exceden el tamaño permitido.', 413)
    case 'CONCILIACION_865_REQUEST_INVALIDO':
    case 'CONCILIACION_865_SOPORTE_INVALIDO': return apiError('Revise los datos y los tres soportes independientes.', 400)
    case 'CONCILIACION_865_SIN_AUTORIZACION': return apiError('No tiene permisos para esta acción', 403)
    case 'CONCILIACION_865_IDENTIDAD': return apiError('La identidad de las facturas o del receptor requiere revisión.', 409)
    case 'CONCILIACION_865_VERSION_OBSOLETA': return apiError('Los datos cambiaron. Revise una nueva propuesta.', 409, { code })
    case 'CONCILIACION_865_CONFLICTO': return apiError('El recibo o la solicitud ya está registrado. Consulte antes de reintentar.', 409, { code })
    case 'CONCILIACION_865_DUPLICADO_REQUIERE_REVISION': return apiError('Un pago duplicado requiere revisión del excedente; no se aplicó.', 409, { code })
    default: return apiError('No pudimos confirmar el resultado. Consulte el registro antes de reintentar.', 500)
  }
}
