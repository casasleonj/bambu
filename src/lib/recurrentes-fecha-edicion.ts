const ZONA_BOGOTA = 'America/Bogota'

export function diaBogotaHabitual(fecha: Date): string {
  return fecha.toLocaleDateString('en-CA', { timeZone: ZONA_BOGOTA })
}

function diaSiguiente(dia: string): string {
  const fecha = new Date(`${dia}T12:00:00Z`)
  fecha.setUTCDate(fecha.getUTCDate() + 1)
  return fecha.toISOString().slice(0, 10)
}

/** No vuelve a abrir fechas ya procesadas, incluidas generaciones anticipadas. */
export function fechaMinimaEdicionHabitual(ultima: Date | null, hoy = new Date()): string {
  const manana = diaSiguiente(diaBogotaHabitual(hoy))
  const luegoDeUltima = ultima ? diaSiguiente(diaBogotaHabitual(ultima)) : manana
  return luegoDeUltima > manana ? luegoDeUltima : manana
}

export function resolverFechaEdicionHabitual(dia: string, ultima: Date | null, hoy = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null
  const calendario = new Date(`${dia}T12:00:00Z`)
  if (Number.isNaN(calendario.getTime()) || calendario.toISOString().slice(0, 10) !== dia) return null
  if (dia < fechaMinimaEdicionHabitual(ultima, hoy)) return null
  const eraDomingo = calendario.getUTCDay() === 0
  const diaAjustado = eraDomingo ? diaSiguiente(dia) : dia
  return { fecha: new Date(`${diaAjustado}T00:00:00-05:00`), dia: diaAjustado, eraDomingo }
}
