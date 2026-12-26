import type { CierreLegacyResponse } from '@/modules/embarques/presentation/CierrePresenter'

export type PreviewCierre = Pick<CierreLegacyResponse, 'caja' | 'conciliacion' | 'responsibilityCases' | 'senales' | 'comisionDetalle' | 'revisionConciliacion'>
export type ResultadoPreview = { clave: string } & (
  | { estado: 'ok'; datos: PreviewCierre }
  | { estado: 'error' }
  | { estado: 'rechazo'; mensaje: string }
)

/** Durante un nuevo debounce/carga, NUNCA usar una respuesta de otro borrador. */
export function previewVigente(resultado: ResultadoPreview | null, clave: string) {
  const actual = resultado?.clave === clave ? resultado : null
  return {
    preview: actual?.estado === 'ok' ? actual.datos : null,
    previewLoading: actual === null,
    previewError: actual?.estado === 'error',
    previewRechazo: actual?.estado === 'rechazo' ? actual.mensaje : null,
  }
}
