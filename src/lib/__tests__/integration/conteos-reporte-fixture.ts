// #1183: el cierre exige los tres conteos del Reporte Jefes. Las pruebas que cierran un día por otros motivos
// mandan estos valores; las que prueban los conteos mandan los suyos (los del cuerpo ganan).
export const CONTEOS_REPORTE_OK = { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 } as const

export function conConteosReporte<T>(body: T): T | (Record<string, unknown> & { conteosReporte: unknown }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  return { conteosReporte: CONTEOS_REPORTE_OK, ...(body as Record<string, unknown>) }
}
