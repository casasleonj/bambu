/**
 * #988 · Vínculo entre una sesión y la credencial con la que se autenticó.
 *
 * Antes de este módulo, la única prueba de identidad en el cambio obligatorio
 * de contraseña era volver a escribir la contraseña temporal. Eso bloqueaba a
 * los usuarios (el formulario no tenía el campo) y no protegía frente a una
 * sesión abierta antes de un reset administrativo.
 *
 * Aquí la prueba se hace en el servidor: cada cuenta lleva `credencialVersion`,
 * que avanza cuando la contraseña cambia o se restablece, y cada sesión guarda
 * la versión con la que fue autenticada. Si no coinciden, la sesión no vale.
 *
 * Las filas históricas nacen con versión -1, de modo que ninguna sobrevive al
 * despliegue: es la transición fail-closed.
 */

export interface VersionCredencial {
  /** Versión guardada en la fila de sesión. `null`/`undefined` = ilegible. */
  sesion: unknown
  /** Versión vigente de la cuenta. */
  usuario: unknown
}

/**
 * ¿La sesión se autenticó con la credencial que hoy está vigente?
 *
 * Falla cerrado: cualquier valor no numérico, ausente o negativo en la sesión
 * devuelve `false`. Un `true` solo se produce con dos enteros iguales.
 */
export function versionCoincide({ sesion, usuario }: VersionCredencial): boolean {
  if (typeof sesion !== 'number' || typeof usuario !== 'number') return false
  if (!Number.isInteger(sesion) || !Number.isInteger(usuario)) return false
  if (sesion < 0 || usuario < 0) return false
  return sesion === usuario
}

/**
 * Versión siguiente tras cambiar o restablecer la credencial.
 *
 * Se calcula en el servidor a partir de la versión leída dentro de la
 * transacción; nunca se toma del cliente ni de una marca temporal.
 */
export function versionSiguiente(actual: number): number {
  if (!Number.isInteger(actual) || actual < 0) return 0
  return actual + 1
}
