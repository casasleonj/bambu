import { comisionaReparto, TIPOS_PAGO_COMISION_REPARTO } from './comision-repartidor-eligibilidad'
import { Prisma } from '@prisma/client'
import { endOfDayBogota, limiteExclusivo, startOfDayBogota } from '@/lib/dates'
import { embarqueUsaEntregaVivaPorFlag, leerMetadata, CAPTURA_ENTREGA_PEDIDO, CAPTURA_CIERRE } from '@/lib/entrega-fisica-viva'
import { calcularPorFuentes, tarifasRepartidor, type TarifasRepartidor, type ComisionRepartidor, type FuenteComision, type RevisionComision, type UnidadesReparto, type PedidoComision } from './comision-repartidor-calculo'
import { leerEntregasConsulta, leerEntregasRegalosDeMisiones, type EntregaConsulta } from './entregas-consulta'
import { detallePorDia, hayUnidades, type EventoDia } from './comision-detalle-pedidos'
export { tarifasRepartidor } from './comision-repartidor-calculo'
export type { TarifasRepartidor, ComisionRepartidor } from './comision-repartidor-calculo'

/** Fuente única de cierre, comisión diaria y nómina (#499).
 * El embarque conserva Embarque.fecha; sin embarque manda el hecho de entrega (#669).
 * Un pago, su medio o el precio de venta no acreditan ninguna entrega.
 */
export type TxComision = Pick<Prisma.TransactionClient, 'embarque' | 'pedido' | 'config' | 'trabajador' | 'historial' | 'embarqueMovimiento'>
type TxEntregasComision = Pick<TxComision, 'embarque' | 'pedido' | 'historial' | 'embarqueMovimiento'>
// #622: nombres del cliente/negocio y líneas del pedido, solo para presentar el detalle por pedido.
const conNombres = Prisma.validator<Prisma.PedidoInclude>()({
  cliente: { select: { nombre: true } },
  negocio: { select: { nombre: true } },
  items: { select: { producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } },
  // #1029 HU-05: decisión del ADMIN al anular; CONSERVA mantiene la comisión del pedido anulado.
  anulacionComision: { select: { decision: true } },
})
const seleccion = Prisma.validator<Prisma.EmbarqueInclude>()({
  pedidos: { include: conNombres },
  actividades: { where: { cantidadCumplida: { gt: 0 } }, select: { id: true, modo: true } },
  movimientos: {
    where: { OR: [
      { tipo: { in: ['ENTREGA', 'VENTA_RUTA'] } },
      { tipo: 'PROMOCION', metadata: { path: ['regaloPedido'], equals: true } },
    ] },
    select: { id: true, tipo: true, producto: true, cantidad: true, createdAt: true, metadata: true, sustitucionEntrega: { select: { id: true } } },
  },
})
type Mision = Prisma.EmbarqueGetPayload<{ include: typeof seleccion }>
type Entregado = { cPacaAguaEnt: number; cPacaHieloEnt: number; cBotellonFabEnt: number | null; cBotellonDomEnt: number | null }
const unidades = (p: Entregado): UnidadesReparto => ({ agua: p.cPacaAguaEnt, hielo: p.cPacaHieloEnt, botellon: (p.cBotellonFabEnt ?? 0) + (p.cBotellonDomEnt ?? 0) })
const vacio = (): UnidadesReparto => ({ agua: 0, hielo: 0, botellon: 0 })
const producto = (p: string) => p === 'PACA_AGUA' ? 'agua' : p === 'PACA_HIELO' ? 'hielo' : p === 'BOTELLON' ? 'botellon' : null
const invalido = (estado: string) => estado === 'ANULADO' || estado === 'CANCELADO'

/** #1029 HU-05: excepciones de validez para la comisión.
 * `invalidos`: pedidos vigentes que se simulan anulados (vista previa de una anulación, nunca se guarda).
 * Un pedido anulado cuya comisión el ADMIN conservó (`AnulacionComision.decision = CONSERVA`) cuenta como entregado. */
export interface ValidezComision { invalidos?: ReadonlySet<string> }
type EstadosPedido = { id: string; estado: string; estadoEntrega: string; anulacionComision?: { decision: string } | null }
const conservaComision = (p: EstadosPedido) => p.anulacionComision?.decision === 'CONSERVA'
/** Estados con que la comisión mira el pedido: simulado anulado, conservado como entregado o los reales. */
function estadosEfectivos(p: EstadosPedido, v: ValidezComision): { estado: string; estadoEntrega: string } {
  if (v.invalidos?.has(p.id)) return { estado: 'ANULADO', estadoEntrega: 'ANULADO' }
  if (conservaComision(p) && p.estadoEntrega === 'ANULADO') return { estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO' }
  return { estado: p.estado, estadoEntrega: p.estadoEntrega }
}
const anuladoParaComision = (p: EstadosPedido, v: ValidezComision) => { const e = estadosEfectivos(p, v); return invalido(e.estadoEntrega) || invalido(e.estado) }
const diaBogota = (f: Date) => f.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

type PedidoDetallable = Prisma.PedidoGetPayload<{ include: typeof conNombres }>
/** Lo pedido y lo entregado (acumulado vigente) de los productos de reparto; prefiere las líneas del pedido. */
function pedidoYEntregado(p: PedidoDetallable): { pedido: UnidadesReparto; entregado: UnidadesReparto } {
  const pedido = vacio(), entregado = vacio()
  if (p.items.length > 0) {
    for (const i of p.items) { const k = producto(i.producto); if (k) { pedido[k] += i.cantPedido + (i.cantRegaloPedido ?? 0); entregado[k] += i.cantEntrega + (i.cantRegaloEntrega ?? 0) } }
  } else {
    pedido.agua = p.cPacaAguaPed; pedido.hielo = p.cPacaHieloPed; pedido.botellon = p.cBotellonFabPed + p.cBotellonDomPed
    entregado.agua = p.cPacaAguaEnt; entregado.hielo = p.cPacaHieloEnt; entregado.botellon = p.cBotellonFabEnt + p.cBotellonDomEnt
  }
  return { pedido, entregado }
}
/** Negocio primero; cliente como dato secundario. */
function nombreDelPedido(p: PedidoDetallable): { nombre: string; cliente?: string } {
  const cli = p.clienteId === 'CONSUMIDOR_FINAL' ? 'Cliente final' : (p.cliente?.nombre ?? '')
  if (p.negocio?.nombre) return { nombre: p.negocio.nombre, cliente: cli && cli !== p.negocio.nombre ? cli : undefined }
  return { nombre: cli || 'Sin nombre' }
}
const comoEventoDia = (e: EntregaConsulta): EventoDia => ({ dia: diaBogota(e.fecha), repartidorId: e.repartidorId, cantidades: e.cantidades, incompleto: e.incompleto, fuente: e.fuente })
/** #622: fila del detalle. `unidades` es lo que el cálculo de dinero ya cuenta para este pedido; el detalle por día solo se muestra si lo reproduce. */
function filaPedido(p: PedidoDetallable, trabajadorId: string, unidades: UnidadesReparto, eventos: EntregaConsulta[], esDiaPropio: (dia: string) => boolean): PedidoComision {
  const { pedido, entregado } = pedidoYEntregado(p)
  const d = detallePorDia({ pedido, entregadoActual: entregado, eventos: eventos.map(comoEventoDia), trabajadorId, esDiaPropio, unidadesComision: unidades })
  return {
    id: p.id, numero: p.numero, href: `/pedidos/${p.id}`, ...nombreDelPedido(p), creadoDia: diaBogota(p.fecha),
    unidades, pedido, entregadoActual: entregado, detalle: d.detalle, dias: d.dias, alDia: d.alDia, pendiente: d.pendiente,
    completoAqui: d.completoAqui, completadoDespues: d.completadoDespues,
  }
}
/** Entrega completa anterior sin detalle por día (excepción histórica ya aceptada por el cálculo). */
function filaHistorica(p: PedidoDetallable, unidades: UnidadesReparto, entregadoAt: Date | null): PedidoComision {
  const { pedido, entregado } = pedidoYEntregado(p)
  return {
    id: p.id, numero: p.numero, href: `/pedidos/${p.id}`, ...nombreDelPedido(p), creadoDia: diaBogota(p.fecha),
    unidades, pedido, entregadoActual: entregado, detalle: 'HISTORICO', entregadoDia: entregadoAt ? diaBogota(entregadoAt) : undefined, completoAqui: false,
  }
}

/** Identidad explícita, sin comparar importes, cantidades ni cercanía temporal. */
async function pedidosConEntregaAtribuida(tx: Pick<TxComision, 'embarque'>, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const filtro = { tipo: { in: ['ENTREGA', 'PROMOCION'] as Array<'ENTREGA' | 'PROMOCION'> }, metadata: { path: ['captura'], equals: CAPTURA_ENTREGA_PEDIDO }, OR: ids.map(id => ({ metadata: { path: ['pedidoId'], equals: id } })) }
  const misiones = await tx.embarque.findMany({
    where: { movimientos: { some: filtro } },
    select: { movimientos: { where: filtro, select: { metadata: true } } },
  })
  return new Set(misiones.flatMap(e => e.movimientos.map(m => leerMetadata(m.metadata).pedidoId).filter((id): id is string => !!id)))
}
const esMisionViva = (e: Mision) => embarqueUsaEntregaVivaPorFlag(e.createdAt) || e.movimientos.some(m => [CAPTURA_ENTREGA_PEDIDO, CAPTURA_CIERRE].includes(leerMetadata(m.metadata).captura ?? ''))

/** #669: una captura moderna rechazada por el lector no se convierte en legado.
 * Solo identifica el formato de origen; las cantidades/fechas las valida el lector común.
 */
async function pedidosConCapturaModerna(tx: Pick<TxComision, 'historial'>, ids: string[]) {
  const pedidos = new Set<string>(), oficina = new Set<string>()
  if (!ids.length) return { pedidos, oficina }
  const filas = await tx.historial.findMany({
    where: { entidad: 'Pedido', accion: 'UPDATE', registroId: { in: ids }, datos: { contains: 'consultaEntrega' } },
    select: { id: true, registroId: true, datos: true },
  })
  for (const f of filas) {
    if (/"consultaEntrega"\s*:/.test(f.datos)) pedidos.add(f.registroId)
    try {
      const datos = JSON.parse(f.datos) as { accion?: string; consultaEntrega?: { eventoEntregaId?: string | null } }
      // Una auditoría espejo de una misión no crea una segunda fuente de oficina.
      if (datos?.accion === 'ENTREGA_OFICINA' && datos.consultaEntrega && datos.consultaEntrega.eventoEntregaId == null) oficina.add(f.id)
    } catch { /* La captura dañada permanece moderna y requiere revisión. */ }
  }
  return { pedidos, oficina }
}

async function fuentesSinEmbarque(tx: TxEntregasComision, trabajadorId: string, ini: Date, fin: Date, detalle: boolean, validez: ValidezComision = {}) {
  const rango = { desde: ini, hasta: limiteExclusivo(fin) }
  const dentro = (fecha: Date) => fecha >= rango.desde && fecha < rango.hasta
  const eventosDelRango = await leerEntregasConsulta(tx, { rango })
  const idsConHechos = [...new Set(eventosDelRango.filter(e => e.repartidorId === trabajadorId).map(e => e.pedidoId))]
  const invalidos = [...(validez.invalidos ?? [])]
  const pedidos = await tx.pedido.findMany({ where: {
    embarqueId: null, canal: 'DOMICILIO',
    AND: [
      // #1029 HU-05: un anulado cuenta solo si el ADMIN conservó su comisión.
      { OR: [
        { estado: { notIn: ['ANULADO', 'CANCELADO'] }, estadoEntrega: { notIn: ['ANULADO', 'CANCELADO'] } },
        { estadoEntrega: 'ANULADO', anulacionComision: { is: { decision: 'CONSERVA' } } },
      ] },
      ...(invalidos.length ? [{ id: { notIn: invalidos } }] : []),
    ],
    OR: [
      { id: { in: idsConHechos } },
      { entregadoPorId: trabajadorId, entregadoAt: { gte: rango.desde, lt: rango.hasta } },
    ],
  }, include: conNombres })
  const ids = pedidos.map(p => p.id)
  const [eventos, yaAtribuidos, capturasModernas] = await Promise.all([
    leerEntregasConsulta(tx, { ids }),
    pedidosConEntregaAtribuida(tx, ids),
    pedidosConCapturaModerna(tx, ids),
  ])
  const porPedido = new Map<string, typeof eventos>()
  for (const e of eventos) porPedido.set(e.pedidoId, [...(porPedido.get(e.pedidoId) ?? []), e])
  const fuentes: FuenteComision[] = []
  const revisiones: RevisionComision[] = []
  const dia = (fecha: Date) => fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  for (const p of pedidos) {
    const revision = (motivo: string) => revisiones.push({ embarqueId: '', motivo: `El pedido #${p.numero} ${motivo}` })
    const hechos = porPedido.get(p.id) ?? []
    if (yaAtribuidos.has(p.id)) {
      // No bloquear a quien ya tiene la entrega verificada en su misión solo
      // por descubrir el mismo pedido en la lectura del rango (#499/#669).
      if ((p.entregadoPorId === trabajadorId && p.entregadoAt && dentro(p.entregadoAt)) ||
        hechos.some(e => capturasModernas.oficina.has(e.id) && e.repartidorId === trabajadorId && dentro(e.fecha))) {
        revision('tiene entregas de embarque y fue desvinculado; concilia el reparto antes de pagar.')
      }
      continue
    }
    const moderna = capturasModernas.pedidos.has(p.id) || hechos.some(e => e.fuente !== 'HISTORICO')
    let u = vacio()
    let historico = false
    if (moderna) {
      // Cada delta pertenece a su fecha y responsable, aunque el pedido siga
      // pendiente o su acumulado/última fecha cambien al completar otra entrega.
      const propios = hechos.filter(e => !e.embarqueId && dentro(e.fecha) && e.repartidorId === trabajadorId)
      for (const e of propios) for (const l of e.cantidades ?? []) {
        const prod = producto(l.producto)
        if (prod) u[prod] += l.cantidad
      }
      if (hechos.some(e => !e.embarqueId && dentro(e.fecha) && (e.repartidorId === trabajadorId || e.repartidorId === null) &&
        (e.cantidades === null || e.incompleto || e.repartidorId === null))) {
        revision('tiene entregas sin detalle completo verificable; concilia el reparto antes de pagar.')
      }
    } else {
      // Conservar la excepción explícita de pedidos completos anteriores sin
      // capturas detalladas; no fabricar deltas para parciales o días distintos.
      const acumulado = unidades(p)
      if (!Object.values(acumulado).some(n => n > 0)) continue
      const contradictorio = hechos.some(e =>
        (e.repartidorId !== null && e.repartidorId !== trabajadorId) ||
        (p.entregadoAt !== null && dia(e.fecha) !== dia(p.entregadoAt)))
      if (estadosEfectivos(p, validez).estadoEntrega !== 'ENTREGADO' || p.entregadoPorId !== trabajadorId ||
        !p.entregadoAt || !dentro(p.entregadoAt) || contradictorio) {
        revision('tiene cantidades históricas que no permiten separar fecha y responsable; concilia el reparto antes de pagar.')
      } else { u = acumulado; historico = true }
    }
    if (Object.values(u).some(n => n > 0)) {
      const fuente: FuenteComision = { id: p.id, numero: p.numero, href: `/pedidos/${p.id}`, origen: 'SIN_EMBARQUE', unidades: u }
      if (detalle) {
        const dIni = diaBogota(ini), dFin = diaBogota(fin)
        fuente.pedidos = [historico ? filaHistorica(p, u, p.entregadoAt) : filaPedido(p, trabajadorId, u, hechos, dia => dia >= dIni && dia <= dFin)]
      }
      fuentes.push(fuente)
    }
  }
  return { fuentes, revisiones }
}

async function fuentesDeMisiones(tx: TxEntregasComision, misiones: Mision[], detalle: boolean, validez: ValidezComision = {}) {
  const idsLegadas = misiones.filter(e => !esMisionViva(e)).map(e => e.id)
  const regalosLegados = await leerEntregasRegalosDeMisiones(tx, idsLegadas)
  // #1392: la reserva explícita permite una entrega parcial en una misión
  // histórica (flag apagado). El pedido se libera al terminar ese tramo, por
  // lo que ya no aparecerá en e.pedidos. La auditoría de asignación identifica
  // candidatos, PERO solo los hechos canónicos con salida exacta acreditan
  // unidades; nunca se usa el límite reservado como prueba de una entrega.
  const reservasPorMision = new Map<string, Set<string>>()
  if (idsLegadas.length) {
    const destinos = new Set(idsLegadas)
    const buscarMision = idsLegadas.map(id=>({datos:{contains:JSON.stringify({embarqueId:id}).slice(1,-1)}}))
    // Las misiones posteriores al primer tramo pueden asignar el remanente
    // completo sin una nueva reserva. Si el pedido se liberó otra vez, el
    // snapshot de salida prueba su identidad, NO sus unidades de comisión.
    const candidatosPorMision = new Map(misiones.filter(e=>destinos.has(e.id)).map(e=>[e.id,new Set(e.pedidos.map(p=>p.id))]))
    const salidas = await tx.historial.findMany({ where: { entidad:'Pedido', accion:'ACUMULADO_SALIDA_MISION', OR:buscarMision }, select:{registroId:true,datos:true} })
    for(const s of salidas) {
      try {
        const x=JSON.parse(s.datos)
        if(typeof x.embarqueId==='string'&&destinos.has(x.embarqueId)) candidatosPorMision.get(x.embarqueId)?.add(s.registroId)
      } catch { /* el snapshot corrupto no acredita una misión */ }
    }
    const candidatos = [...new Set([...candidatosPorMision.values()].flatMap(ids=>[...ids]))]
    const reservas = await tx.historial.findMany({ where: {
      entidad: 'Pedido', accion: 'RESERVA_PARCIAL_EMBARQUE',
      OR: [...buscarMision,...(candidatos.length?[{registroId:{in:candidatos}}]:[])],
    }, select: {registroId:true,datos:true} })
    const historialReserva = new Set<string>()
    for (const r of reservas) {
      try {
        const x=JSON.parse(r.datos)
        if(x.version!==1 || typeof x.embarqueId!=='string') continue
        historialReserva.add(r.registroId)
        if(!destinos.has(x.embarqueId))continue
        const ids=reservasPorMision.get(x.embarqueId)??new Set<string>()
        ids.add(r.registroId);reservasPorMision.set(x.embarqueId,ids)
      } catch { /* nunca inferir una identidad de reserva dañada */ }
    }
    for(const [mision,pedidos] of candidatosPorMision) {
      const ids=reservasPorMision.get(mision)??new Set<string>()
      for(const id of pedidos)if(historialReserva.has(id))ids.add(id)
      if(ids.size)reservasPorMision.set(mision,ids)
    }
  }
  const idsReservados = [...new Set([...reservasPorMision.values()].flatMap(ids=>[...ids]))]
  // La asignación actual de Pedido puede ser otra misión. Resolver la identidad
  // del evento por su pedidoId, sin exigir que siga vinculado al embarque original.
  const ids = [...new Set([...misiones.flatMap(e => e.movimientos.map(m => leerMetadata(m.metadata).pedidoId).filter((id): id is string => !!id)),
    ...regalosLegados.map(e => e.pedidoId),...idsReservados])]
  const pedidos = ids.length ? await tx.pedido.findMany({ where: { id: { in: ids } }, include: conNombres }) : []
  const porId = new Map(pedidos.map(p => [p.id, p]))
  // #622: entregas por día de los pedidos de las misiones (mismo lector que la comisión sin embarque).
  const eventosPorPedido = new Map<string, EntregaConsulta[]>()
  if ((detalle || idsReservados.length) && ids.length) for (const ev of await leerEntregasConsulta(tx, { ids })) eventosPorPedido.set(ev.pedidoId, [...(eventosPorPedido.get(ev.pedidoId) ?? []), ev])
  const legadosConEventos = await pedidosConEntregaAtribuida(tx, [...new Set(misiones.filter(e => !esMisionViva(e)).flatMap(e => e.pedidos.map(p => p.id)))])
  const fuentes: FuenteComision[] = []
  const revisiones: RevisionComision[] = []
  for (const e of misiones) {
    // Un CIERRE etiquetado conserva su procedencia aun después de apagar el flag.
    const vivo = esMisionViva(e)
    const u = vacio()
    const porPedidoU = new Map<string, { u: UnidadesReparto; dias: Set<string> }>()
    const sinPedido = vacio()
    const filas: PedidoComision[] = []
    const revision = (motivo: string) => {
      if (!revisiones.some(r => r.embarqueId === e.id && r.motivo === motivo)) revisiones.push({ embarqueId: e.id, motivo })
    }
    if (vivo) {
      if (e.movimientos.length === 0 && e.pedidos.some(p => p.canal === 'DOMICILIO' && !anuladoParaComision(p, validez) && Object.values(unidades(p)).some(n => n > 0))) {
        revision('Hay cantidades entregadas sin eventos de esta misión; no se atribuye el acumulado al último repartidor.')
      }
      for (const m of e.movimientos) {
        const prod = producto(m.producto)
        if (!prod || m.sustitucionEntrega.length > 0) continue // cambios no son ventas entregadas
        const meta = leerMetadata(m.metadata)
        if (meta.posCierre) { revision('Hay entregas posteriores al cierre que requieren conciliación.'); continue }
        if (m.tipo === 'VENTA_RUTA' || meta.captura === CAPTURA_CIERRE) {
          // El cierre escribe solo su delta + ventas libres previas, separado de
          // los eventos ya atribuidos. VENTA_RUTA son las nuevas ventas del cierre.
          u[prod] += m.cantidad
          sinPedido[prod] += m.cantidad
        } else if (meta.captura === CAPTURA_ENTREGA_PEDIDO) {
          const pedido = meta.pedidoId ? porId.get(meta.pedidoId) : undefined
          if (!pedido) { revision('Una entrega no tiene un pedido verificable.'); continue }
          if (!anuladoParaComision(pedido, validez)) {
            u[prod] += m.cantidad
            const f = porPedidoU.get(pedido.id) ?? { u: vacio(), dias: new Set<string>() }
            f.u[prod] += m.cantidad; f.dias.add(diaBogota(m.createdAt))
            porPedidoU.set(pedido.id, f)
          }
        } else {
          revision('Hay entregas sin identidad verificable; no se emparejan por cantidad.');
        }
      }
      if (e.movimientos.some(m => m.tipo === 'VENTA_RUTA' || leerMetadata(m.metadata).captura === CAPTURA_CIERRE) && e.pedidos.some(p => anuladoParaComision(p, validez) && Object.values(unidades(p)).some(n => n > 0))) {
        revision('Un pedido anulado afecta cantidades agregadas del cierre.');
      }
    } else {
      if (e.actividades.length > 0) revision('La misión histórica tiene actividades cumplidas sin eventos que permitan separar el reparto del retiro en punto.')
      const reservados=reservasPorMision.get(e.id)??new Set<string>()
      for (const id of reservados) {
        const p=porId.get(id)
        if (!p || p.canal!=='DOMICILIO' || anuladoParaComision(p,validez)) continue
        const hechos=(eventosPorPedido.get(id)??[]).filter(h=>h.embarqueSalidaId===e.id &&
          (h.fuente==='EXIGIBLE_CIERRE'||h.fuente==='AUDITORIA'||h.fuente==='MOVIMIENTO'))
        const f={u:vacio(),dias:new Set<string>()}
        for(const h of hechos) {
          if(h.incompleto||!h.cantidades||h.repartidorId!==null&&h.repartidorId!==e.trabajadorId) {
            revision(`El pedido #${p.numero} tiene entrega parcial sin evidencia completa.`);continue
          }
          for(const l of h.cantidades) {
            const k=producto(l.producto)
            if(k){u[k]+=l.cantidad;f.u[k]+=l.cantidad}
          }
          f.dias.add(diaBogota(h.fecha))
        }
        if(hayUnidades(f.u))porPedidoU.set(id,f)
        else if(e.pedidos.some(l=>l.id===id&&estadosEfectivos(l,validez).estadoEntrega==='ENTREGADO'))
          revision(`El pedido #${p.numero} tiene una entrega completa sin evidencia de esta misión.`)
      }
      for (const hecho of regalosLegados.filter(h => h.embarqueId === e.id && !reservados.has(h.pedidoId))) {
        const p = porId.get(hecho.pedidoId)
        if (!p || hecho.incompleto || !hecho.cantidades || hecho.repartidorId !== e.trabajadorId) {
          revision('Una entrega con regalo no tiene desglose y responsable completos; concilia el reparto antes de pagar.')
          continue
        }
        if (p.canal !== 'DOMICILIO' || invalido(estadosEfectivos(p, validez).estadoEntrega)) continue
        const f = porPedidoU.get(p.id) ?? { u: vacio(), dias: new Set<string>() }
        for (const l of hecho.cantidades) {
          const k = producto(l.producto)
          if (k) { u[k] += l.cantidad; f.u[k] += l.cantidad }
        }
        f.dias.add(diaBogota(hecho.fecha))
        porPedidoU.set(p.id, f)
      }
      // Excepción histórica explícita: no fabricar eventos a partir del acumulado.
      // Punto sin evidencia de reparto no acredita una entrega domiciliaria.
      for (const p of e.pedidos) {
        if (reservados.has(p.id)) continue // sólo evidencia explícita de la misión
        if (p.items.some(i => (i.cantRegaloPedido ?? 0) > 0)) continue // ya contado por hechos explícitos de esta misión
        const ef = estadosEfectivos(p, validez)
        if (p.canal !== 'DOMICILIO' || ef.estadoEntrega !== 'ENTREGADO' || invalido(ef.estado)) continue
        if (legadosConEventos.has(p.id)) {
          revision(`El pedido #${p.numero} tiene entregas atribuidas a otra misión; su acumulado no permite separar el reparto de esta misión histórica.`)
          continue
        }
        const n = unidades(p)
        u.agua += n.agua; u.hielo += n.hielo; u.botellon += n.botellon
        if (detalle && hayUnidades(n)) filas.push(filaHistorica(p, n, p.entregadoAt))
      }
    }
    const fuente: FuenteComision = { id: e.id, numero: e.numero, href: `/embarques/${e.id}`, origen: vivo ? 'EMBARQUE_VIVO' : 'EMBARQUE_LEGADO', unidades: u }
    if (detalle) {
      for (const [id, f] of porPedidoU) {
        const p = porId.get(id)
        if (p && hayUnidades(f.u)) filas.push(filaPedido(p, e.trabajadorId, f.u, eventosPorPedido.get(id) ?? [], dia => f.dias.has(dia)))
      }
      fuente.pedidos = filas.sort((a, b) => a.numero - b.numero)
      fuente.sinPedido = sinPedido
    }
    fuentes.push(fuente)
  }
  return { fuentes, revisiones }
}

/** Una misión, misma regla que la nómina; también dentro del dry-run transaccional. */
export async function comisionDeEmbarque(tx: TxComision, embarqueId: string): Promise<ComisionRepartidor> {
  const e = await tx.embarque.findUniqueOrThrow({ where: { id: embarqueId }, include: { ...seleccion, trabajador: true } })
  const config = await tx.config.findUnique({ where: { clave: 'COM_REPARTIDOR' } })
  const tarifas = tarifasRepartidor(e.trabajador, config ? Number(config.valor) : undefined)
  if (!comisionaReparto(e.trabajador.usaMoto, e.trabajador.tipoPago)) return calcularPorFuentes([], tarifas)
  const { fuentes, revisiones } = await fuentesDeMisiones(tx, [e], true)
  return calcularPorFuentes(fuentes, tarifas, revisiones)
}

/** Fuente canónica sin valorar: conserva identidad y atribución de #499/#669. */
export async function leerFuentesComisionRepartidor(tx: TxEntregasComision, trabajadorId: string, ini: Date, fin: Date, opciones: { detallePedidos?: boolean; validez?: ValidezComision } = {}): Promise<{ fuentes: FuenteComision[]; revisiones: RevisionComision[] }> {
  const detalle = opciones.detallePedidos === true // #622: solo cierre y cierre de embarque; la nómina no lo necesita
  // #746: `fin` es inclusivo en ms; `lt fin+1ms` no pierde el embarque guardado con microsegundos en el último ms.
  const embarques = await tx.embarque.findMany({ where: { trabajadorId, fecha: { gte: ini, lt: limiteExclusivo(fin) }, estado: 'CERRADO' }, include: seleccion })
  const { fuentes, revisiones } = await fuentesDeMisiones(tx, embarques, detalle, opciones.validez)
  const sinEmbarque = await fuentesSinEmbarque(tx, trabajadorId, ini, fin, detalle, opciones.validez)
  fuentes.push(...sinEmbarque.fuentes)
  revisiones.push(...sinEmbarque.revisiones)
  return { fuentes, revisiones }
}

/** Comisión en [ini, fin]; quien llama decide la elegibilidad COMISION/MIXTO. */
export async function calcularComisionRepartidor(tx: TxEntregasComision, trabajadorId: string, ini: Date, fin: Date, tarifas: TarifasRepartidor, opciones: { detallePedidos?: boolean; validez?: ValidezComision } = {}): Promise<ComisionRepartidor> {
  const { fuentes, revisiones } = await leerFuentesComisionRepartidor(tx, trabajadorId, ini, fin, opciones)
  return calcularPorFuentes(fuentes, tarifas, revisiones)
}

export interface ComisionRepartidorDia extends ComisionRepartidor { trabajadorId: string; nombre: string }
export async function comisionRepartidoresDelDia(tx: TxComision, fecha: string, opciones: { validez?: ValidezComision } = {}): Promise<ComisionRepartidorDia[]> {
  const ini = startOfDayBogota(fecha), fin = endOfDayBogota(fecha)
  const [config, trabajadores] = await Promise.all([
    tx.config.findUnique({ where: { clave: 'COM_REPARTIDOR' } }),
    tx.trabajador.findMany({ where: { activo: true, usaMoto: true, tipoPago: { in: [...TIPOS_PAGO_COMISION_REPARTO] } }, select: { id: true, nombre: true, comRepartAgua: true, comRepartHielo: true, comRepartBotellon: true }, orderBy: { nombre: 'asc' } }),
  ])
  const filas: ComisionRepartidorDia[] = []
  for (const t of trabajadores) {
    const c = await calcularComisionRepartidor(tx, t.id, ini, fin, tarifasRepartidor(t, config ? Number(config.valor) : undefined), { detallePedidos: true, validez: opciones.validez })
    filas.push({ trabajadorId: t.id, nombre: t.nombre, ...c })
  }
  return filas
}
