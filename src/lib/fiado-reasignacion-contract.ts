/** #865: saldo de un expediente de fiado y sus tramos. Todo en centavos enteros.
 * Un traslado entre trabajadores no es un abono ni aumenta el principal. */
export interface TramoFiado865 {
  deudaId: string
  trabajadorId: string
  original: number
  pendiente: number
  recuperado: number
}
export interface MovimientoFiado865 {
  id: string
  origenId: string
  destinoId: string
  monto: number
}
export interface ExpedienteFiado865 {
  raizId: string
  principal: number
  tramos: readonly TramoFiado865[]
  movimientos: readonly MovimientoFiado865[]
}
const valido = (n: number) => Number.isSafeInteger(n) && n >= 0
const identificador = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s
function exigir(ok: boolean): asserts ok {
  if (!ok) throw new Error('EXPEDIENTE_865_INCONSISTENTE')
}
function sumar(a: number, b: number) {
  const total = a + b
  exigir(valido(total))
  return total
}

/** Falla cerrado ante un tramo huérfano, un ciclo o un saldo sin evidencia de recuperación. */
export function proyectarExpedienteFiado865(e: ExpedienteFiado865) {
  exigir(identificador(e.raizId) && valido(e.principal) && e.principal > 0)
  const tramos = new Map<string, TramoFiado865>()
  for (const t of e.tramos) {
    exigir(identificador(t.deudaId) && identificador(t.trabajadorId) && !tramos.has(t.deudaId))
    exigir([t.original, t.pendiente, t.recuperado].every(valido) && t.original > 0)
    tramos.set(t.deudaId, t)
  }
  exigir(tramos.get(e.raizId)?.original === e.principal)
  const entradas = new Map<string, MovimientoFiado865>()
  const salidas = new Map<string, MovimientoFiado865[]>()
  const ids = new Set<string>()
  for (const m of e.movimientos) {
    const origen = tramos.get(m.origenId)
    const destino = tramos.get(m.destinoId)
    exigir(identificador(m.id) && !ids.has(m.id) && !!origen && !!destino)
    exigir(m.destinoId !== e.raizId && !entradas.has(m.destinoId) && origen.trabajadorId !== destino.trabajadorId)
    exigir(valido(m.monto) && m.monto > 0 && destino.original === m.monto)
    ids.add(m.id)
    entradas.set(m.destinoId, m)
    salidas.set(m.origenId, [...(salidas.get(m.origenId) ?? []), m])
  }
  const visitados = new Set<string>()
  const cola = [e.raizId]
  for (let i = 0; i < cola.length; i++) {
    const id = cola[i]
    exigir(!visitados.has(id))
    visitados.add(id)
    for (const m of salidas.get(id) ?? []) cola.push(m.destinoId)
  }
  exigir(visitados.size === tramos.size)
  let pendiente = 0
  let recuperado = 0
  const porTrabajador = new Map<string, number>()
  const detalle = e.tramos.map(t => {
    const reasignado = (salidas.get(t.deudaId) ?? []).reduce((n, m) => sumar(n, m.monto), 0)
    exigir(t.original === sumar(sumar(t.pendiente, t.recuperado), reasignado))
    pendiente = sumar(pendiente, t.pendiente)
    recuperado = sumar(recuperado, t.recuperado)
    porTrabajador.set(t.trabajadorId, sumar(porTrabajador.get(t.trabajadorId) ?? 0, t.pendiente))
    return { ...t, reasignado }
  })
  exigir(sumar(pendiente, recuperado) === e.principal)
  return { principal: e.principal, pendiente, recuperado, saldada: pendiente === 0, detalle,
    responsables: [...porTrabajador].map(([trabajadorId, saldo]) => ({ trabajadorId, pendiente: saldo })) }
}

/** Propuesta de movimiento; no otorga permisos. El adaptador revalida bajo bloqueo. */
export function calcularReasignacionFiado865(e: ExpedienteFiado865, origenId: string, destinoTrabajadorId: string, monto: number) {
  const p = proyectarExpedienteFiado865(e)
  const origen = p.detalle.find(t => t.deudaId === origenId)
  if (!origen || !identificador(destinoTrabajadorId) || origen.trabajadorId === destinoTrabajadorId ||
      !valido(monto) || monto <= 0 || monto > origen.pendiente) throw new Error('REASIGNACION_865_INVALIDA')
  return { origenPendiente: origen.pendiente - monto, destinoOriginal: monto,
    pendienteGlobal: p.pendiente, recuperadoGlobal: p.recuperado }
}
