/**
 * #630 F1-B2. Adaptador de evidencia cruda, separado del lector oficial.
 * No deducir fecha física a partir de createdAt ni la devolución de una anulación.
 */
import { CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO } from './entrega-fisica-viva'
import { diaColombia } from './declaracion-fecha-venta-libre-630'
import type { HechoEntrega630, TiempoEntrega630 } from './proyeccion-entregas-630'

export interface AuditoriaCruda630 {
  id: string
  registroId: string
  datos: string
  fecha?: Date // momento del registro, no necesariamente de la entrega
}
export interface MovimientoCrudo630 {
  id: string
  producto: string
  tipo: 'ENTREGA' | 'PROMOCION' | string
  cantidad: number
  metadata: unknown
}
export interface EvidenciaLinea630 {
  pedidoId: string
  producto: string
  hecho: HechoEntrega630
  auditorias: string[]
  movimientos: string[]
}
export interface IncidenciaEvidencia630 {
  pedidoId: string
  codigo: string
  fuentes: string[]
}
type Candidato = { pedidoId: string; producto: string; hecho: HechoEntrega630; fuente: string }

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v : null
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const productos = new Set(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO'])
const clave = (...partes: string[]) => JSON.stringify(partes)
const tiempo = (d: Record<string, unknown>): TiempoEntrega630 => {
  const f = str(d.fecha)
  // El escritor actual usa toISOString. No interpretar fechas locales implícitas.
  if (!f || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(f) ||
      !Number.isFinite(Date.parse(f)) || new Date(f).toISOString() !== f) return { tipo: 'DESCONOCIDO' }
  if (d.precisionFecha === 'DIA') return { tipo: 'VERIFICADO_DIA', dia: diaColombia(new Date(f)) }
  if (d.precisionFecha === 'INSTANTE') return { tipo: 'VERIFICADO_INSTANTE', instante: f }
  return { tipo: 'DESCONOCIDO' }
}

/** Recibe solo auditorías Pedido UPDATE y movimientos explícitos sin sustitución.
 * El adaptador de BD conserva el alcance y verifica estas condiciones. */
export function adaptarEvidenciaCruda630(auditorias: readonly AuditoriaCruda630[], movimientos: readonly MovimientoCrudo630[]) {
  const incidencias: IncidenciaEvidencia630[] = []
  const indiciosLegado: { pedidoId: string; auditoriaId: string; fechaRegistro: string | null;
    fechaDeclarada: string | null; cantidad: null; certeza: 'INDICIO_NO_CERTIFICADO' }[] = []
  const informar = (pedidoId: string, codigo: string, fuentes: string[]) =>
    incidencias.push({ pedidoId, codigo, fuentes: [...new Set(fuentes)].sort() })
  const audit = new Map<string, Candidato[]>()
  const mov = new Map<string, Array<{ id: string; tipo: string; cantidad: number }>>()
  const dueños = new Map<string, Set<string>>()
  const bloqueados = new Set<string>()
  const cabeceras = new Map<string, Set<string>>()
  const partes = new Map<string, { pedidoId: string; producto: string; identidad: string; evento: string | null }>()
  const asociar = (evento: string, pedidoId: string) => {
    const ids = dueños.get(evento) ?? new Set<string>()
    ids.add(pedidoId); dueños.set(evento, ids)
  }
  for (const a of auditorias) {
    let datos: Record<string, unknown> | null
    try { datos = obj(JSON.parse(a.datos)) } catch {
      informar(a.registroId, 'AUDITORIA_JSON_INVALIDO', [a.id]); continue
    }
    if (!datos || !['ENTREGA', 'ENTREGA_OFICINA'].includes(String(datos.accion))) continue
    const d = obj(datos.consultaEntrega)
    if (d?.version !== 1) {
      // #516 anterior: conservar la pista original, sin repartir el acumulado.
      const declarada = str(datos.fechaEntrega)
      const registro = a.fecha && Number.isFinite(+a.fecha) ? a.fecha.toISOString() : null
      indiciosLegado.push({ pedidoId: a.registroId, auditoriaId: a.id, fechaRegistro: registro,
        fechaDeclarada: declarada, cantidad: null, certeza: 'INDICIO_NO_CERTIFICADO' })
      informar(a.registroId, 'AUDITORIA_LEGADO_SIN_DESGLOSE', [a.id]); continue
    }
    const evento = str(d.eventoEntregaId)
    const identidad = evento ? clave('evento', evento) : clave('auditoria', a.id)
    const cabecera = clave(a.registroId, identidad)
    if (evento) {
      asociar(evento, a.registroId)
      const ids = cabeceras.get(cabecera) ?? new Set<string>()
      ids.add(a.id); cabeceras.set(cabecera, ids)
    }
    if (d.posCierre === true) informar(a.registroId, 'ENTREGA_POST_CIERRE', [a.id])
    const t = tiempo(d)
    if (t.tipo === 'DESCONOCIDO') informar(a.registroId, 'FECHA_AUDITORIA_NO_ACREDITADA', [a.id])
    const lineas = Array.isArray(d.cantidades) ? d.cantidades : []
    const vistos = new Set<string>()
    if (!lineas.length) {
      bloqueados.add(cabecera)
      informar(a.registroId, 'AUDITORIA_SIN_LINEAS', [a.id])
    }
    for (const raw of lineas) {
      const l = obj(raw), producto = str(l?.producto)
      if (!l || !producto || !productos.has(producto) || vistos.has(producto) ||
          !nat(l.cantidad) || (l.cantidadRegalo !== undefined &&
          (!nat(l.cantidadRegalo) || !nat(l.cantidadConPrecio) ||
           l.cantidadRegalo + l.cantidadConPrecio !== l.cantidad))) {
        bloqueados.add(cabecera)
        informar(a.registroId, 'LINEAS_AUDITORIA_INVALIDAS', [a.id]); continue
      }
      vistos.add(producto)
      if (l.cantidad === 0) continue
      const k = clave(a.registroId, identidad, producto)
      partes.set(k, { pedidoId: a.registroId, producto, identidad, evento })
      const candidato: Candidato = { pedidoId: a.registroId, producto, fuente: a.id,
        hecho: { identidad, cantidad: l.cantidad, cantidadRegalo: nat(l.cantidadRegalo) ? l.cantidadRegalo : null, tiempo: t } }
      audit.set(k, [...(audit.get(k) ?? []), candidato])
    }
  }
  for (const m of movimientos) {
    const d = obj(m.metadata), pedidoId = str(d?.pedidoId), evento = str(d?.eventoEntregaId)
    if (!d || !pedidoId || ![CAPTURA_ENTREGA_PEDIDO, CAPTURA_REGALO_LEGADO].includes(String(d.captura))) continue
    if (d.captura === CAPTURA_REGALO_LEGADO) {
      // El escritor legado puede omitir eventoEntregaId en la auditoría. No sumar
      // este regalo como entrega adicional sin demostrar el vínculo.
      informar(pedidoId, 'REGALO_LEGADO_VINCULO_NO_CERTIFICADO', [m.id]); continue
    }
    if (!evento || !productos.has(m.producto) || !nat(m.cantidad) || m.cantidad === 0 ||
        !['ENTREGA', 'PROMOCION'].includes(m.tipo)) {
      informar(pedidoId, 'MOVIMIENTO_NO_ACREDITADO', [m.id])
      if (evento) bloqueados.add(clave(pedidoId, clave('evento', evento)))
      continue
    }
    asociar(evento, pedidoId)
    const identidad = clave('evento', evento), k = clave(pedidoId, identidad, m.producto)
    partes.set(k, { pedidoId, producto: m.producto, identidad, evento })
    if (d.posCierre === true) informar(pedidoId, 'ENTREGA_POST_CIERRE', [m.id])
    mov.set(k, [...(mov.get(k) ?? []), { id: m.id, tipo: m.tipo, cantidad: m.cantidad }])
  }
  const lineas: EvidenciaLinea630[] = []
  for (const [k, p] of [...partes].sort(([a], [b]) => a.localeCompare(b))) {
    const a = audit.get(k) ?? [], m = mov.get(k) ?? []
    const idsA = [...new Set(a.map(x => x.fuente))].sort(), idsM = [...new Set(m.map(x => x.id))].sort()
    const cabecera = clave(p.pedidoId, p.identidad)
    const fuentes = [...idsA, ...idsM, ...(cabeceras.get(cabecera) ?? [])]
    if (bloqueados.has(cabecera) || (p.evento && (dueños.get(p.evento)?.size ?? 0) > 1)) {
      informar(p.pedidoId, 'IDENTIDAD_EVIDENCIA_EN_CONFLICTO', fuentes); continue
    }
    // Dos auditorías del mismo evento deben acreditar exactamente los mismos productos.
    if (cabeceras.has(cabecera) && idsA.length !== cabeceras.get(cabecera)!.size) {
      informar(p.pedidoId, 'AUDITORIA_ESPEJO_SIN_LINEA', fuentes); continue
    }
    const firmas = new Set(a.map(x => JSON.stringify(x.hecho)))
    const entregas = m.filter(x => x.tipo === 'ENTREGA'), regalos = m.filter(x => x.tipo === 'PROMOCION')
    if (firmas.size > 1 || entregas.length > 1 || regalos.length > 1) {
      informar(p.pedidoId, 'VERSIONES_EVIDENCIA_EN_CONFLICTO', fuentes); continue
    }
    const comercial = entregas[0]?.cantidad ?? 0, regalo = regalos[0]?.cantidad ?? 0
    const total = comercial + regalo
    if (!nat(total)) { informar(p.pedidoId, 'SUMA_MOVIMIENTOS_INVALIDA', fuentes); continue }
    if (a.length) {
      const h = a[0].hecho
      if (m.length && (total !== h.cantidad || (h.cantidadRegalo !== null && regalo !== h.cantidadRegalo))) {
        informar(p.pedidoId, 'AUDITORIA_MOVIMIENTO_NO_COINCIDEN', fuentes); continue
      }
      lineas.push({ ...p, hecho: h, auditorias: idsA, movimientos: idsM })
    } else if (m.length) {
      // Solo se conoce el movimiento, no la fecha efectiva. No usar su createdAt.
      informar(p.pedidoId, 'MOVIMIENTO_SIN_AUDITORIA', fuentes)
      lineas.push({ ...p, hecho: { identidad: p.identidad, cantidad: total, cantidadRegalo: regalo,
        tiempo: { tipo: 'DESCONOCIDO' } }, auditorias: [], movimientos: idsM })
    }
  }
  return { lineas, incidencias, indiciosLegado: indiciosLegado.sort((a, b) => a.auditoriaId.localeCompare(b.auditoriaId)) }
}
