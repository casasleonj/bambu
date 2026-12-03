/**
 * #1142 — Separar el dinero del día entre lo que ya se verificó y lo que sigue
 * sin verificar.
 *
 * El problema que resuelve: el cierre sumaba en «cobrado hoy» los pagos
 * digitales que nacen `REPORTADO` (alguien dijo que pagó, nadie lo cruzó aún
 * contra el extracto). La pantalla los presentaba con la frase «ese dinero
 * llegó a la cuenta» y cuadraba el total con ellos dentro, mientras más abajo
 * listaba esos mismos pagos como pendientes. El usuario leía dos veces el mismo
 * importe con dos significados opuestos.
 *
 * Regla: sólo cuenta como cobrado lo que está `CONFIRMADO`. Lo demás se
 * informa, no se suma.
 *
 * `DISCREPANTE` tampoco es dinero recibido: el ADR lo define como un pago que
 * alguien marcó como no coincidente con el extracto. Sumarlo sería peor que
 * sumar un pendiente, así que cae del lado de «por verificar».
 */

export type EstadoConfirmacion = 'CONFIRMADO' | 'REPORTADO' | 'DISCREPANTE' | null | undefined

export type PagoDelDia = {
  metodo: string
  /** Importe tal como llega del repositorio (Decimal, string o number). */
  monto: unknown
  confirmacion: EstadoConfirmacion
}

export type SeparacionCobros = {
  /** Dinero que el sistema puede afirmar que entró: sólo `CONFIRMADO`. */
  confirmado: number
  /** Dinero reportado que nadie ha verificado todavía, incluido `DISCREPANTE`. */
  porConfirmar: number
}

const aNumero = (monto: unknown): number => {
  const n = typeof monto === 'number' ? monto : Number(monto)
  return Number.isFinite(n) ? n : 0
}

/**
 * Clasifica los pagos capturados del día por su estado real de confirmación.
 *
 * No se asume nada por el método de pago: `EFECTIVO` nace `CONFIRMADO`, pero un
 * cambio de configuración (`METODOS_REQUIEREN_CONFIRMACION`) puede hacer que
 * otro método también lo haga, y un pago puede seguir `REPORTADO` aunque su
 * método no lo exija. Se lee el estado, no el método.
 *
 * @param pagos  pagos capturados HOY (con su estado de confirmación)
 */
export function separarPorConfirmacion(pagos: PagoDelDia[]): SeparacionCobros {
  let confirmado = 0
  let porConfirmar = 0
  for (const p of pagos) {
    const monto = aNumero(p.monto)
    if (p.confirmacion === 'CONFIRMADO') confirmado += monto
    // `null`/`undefined` (legado anterior al ADR) se trata como no verificado:
    // el silencio de la base no es prueba de que el dinero llegó.
    else porConfirmar += monto
  }
  // Se redondea a centavos para que la suma no arrastre error de coma flotante
  // y el total confirmado + pendiente cuadre exactamente con el bruto.
  return {
    confirmado: Math.round(confirmado * 100) / 100,
    porConfirmar: Math.round(porConfirmar * 100) / 100,
  }
}
