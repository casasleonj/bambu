/** #630 F1-B2: evidencia de venta nacida entregada, NO fecha oficial nueva.
 * La declaración/captura y el registro son atributos del mismo hecho físico.
 */
import { diaColombia, errorDeclaracionFechaVentaLibre, type DeclaracionFechaVentaLibre } from './declaracion-fecha-venta-libre-630'
import { esVentaEntregadaAlCrear, esVentaMostradorEntregadaAlVender } from './venta-mostrador'
import type { HechoEntrega630, TiempoEntrega630 } from './proyeccion-entregas-630'

export interface VentaNacimiento630 {
  id: string
  canal: string
  origen: string
  estadoEntrega: string
  fecha: Date
  entregadoAt: Date | null
  embarqueOrigenId: string | null
  occurredAt: Date | null
  capturedAt: Date | null
  serverReceivedAt: Date | null
  clasificacionTemporal: string | null
  items: readonly { producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido: number; cantRegaloEntrega: number }[]
  _count: { ajustesCantidad: number; reduccionesComerciales: number }
}
export interface DeclaracionCruda630 { id: string; registroId: string; datos: string; fecha: Date }
const nat = (n: number) => Number.isSafeInteger(n) && n >= 0
const iso = (d: Date | null) => d && Number.isFinite(+d) ? d.toISOString() : null
const productos = new Set(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO'])

export function adaptarVentaNacimiento630(p: VentaNacimiento630, declaraciones: readonly DeclaracionCruda630[], tieneEvidenciaEntrega: boolean) {
  const ds = declaraciones.filter(d => d.registroId === p.id)
  const motivos: string[] = []
  const procedencia = {
    fechaRegistro: iso(p.fecha), entregadoAt: iso(p.entregadoAt),
    occurredAt: iso(p.occurredAt), capturedAt: iso(p.capturedAt),
    serverReceivedAt: iso(p.serverReceivedAt), clasificacionTemporal: p.clasificacionTemporal,
    declaraciones: ds.map(d => d.id).sort(),
  }
  const vacio = () => ({ lineas: [] as { producto: string; hecho: HechoEntrega630 }[], motivos, procedencia })
  // Nunca sumar el acumulado sobre auditorías, movimientos o indicios de otra entrega.
  if (tieneEvidenciaEntrega) {
    if (ds.length) motivos.push('DECLARACION_CON_OTRA_EVIDENCIA_REVISAR')
    return vacio()
  }
  const libre = p.origen === 'VENTA_LIBRE'
  if (!(esVentaEntregadaAlCrear(p) || (!libre && esVentaMostradorEntregadaAlVender(p)))) {
    if (ds.length) motivos.push('DECLARACION_SIN_NACIMIENTO_ENTREGADO_ACREDITADO')
    return vacio()
  }
  if (p._count.ajustesCantidad || p._count.reduccionesComerciales || !p.items.length ||
      new Set(p.items.map(i => i.producto)).size !== p.items.length ||
      p.items.some(i => !productos.has(i.producto) || ![i.cantPedido, i.cantEntrega, i.cantRegaloPedido, i.cantRegaloEntrega].every(nat) ||
        i.cantPedido !== i.cantEntrega || i.cantRegaloPedido !== i.cantRegaloEntrega ||
        !nat(i.cantEntrega + i.cantRegaloEntrega))) {
    motivos.push('NACIMIENTO_ENTREGADO_SIN_CANTIDAD_ACREDITADA')
    return vacio()
  }
  let tiempo: TiempoEntrega630
  if (!libre) {
    if (ds.length) { motivos.push('DECLARACION_ORIGEN_INCOMPATIBLE'); return vacio() }
    // El mostrador se entrega al vender; para rápida en ruta, no certificar hora.
    tiempo = p.canal === 'PUNTO' && esVentaMostradorEntregadaAlVender(p)
      ? { tipo: 'VERIFICADO_INSTANTE', instante: p.entregadoAt!.toISOString() }
      : { tipo: 'CONVENCIONAL', dia: diaColombia(p.fecha) }
  } else if (ds.length) {
    // B1b solo se escribe en la transacción del cierre, no en venta libre API.
    const valores: DeclaracionFechaVentaLibre[] = []
    for (const a of ds) {
      try {
        const d = JSON.parse(a.datos)
        const valor: DeclaracionFechaVentaLibre = { precision: d.precision, fecha: d.fechaDeclarada,
          ...(d.horaDeclarada !== null && d.horaDeclarada !== undefined ? { hora: d.horaDeclarada } : {}) }
        if (d.version !== 1 || d.evento !== 'DECLARACION_FECHA_VENTA_LIBRE_630' ||
            d.fuente !== 'OPERADOR_CIERRE_EMBARQUE' || d.estado !== 'DECLARADA_NO_CERTIFICADA' ||
            !p.embarqueOrigenId || d.embarqueId !== p.embarqueOrigenId ||
            !Number.isFinite(+a.fecha) || d.registradaEn !== a.fecha.toISOString() ||
            +a.fecha !== +p.fecha || p.serverReceivedAt || p.occurredAt || p.capturedAt ||
            (valor.precision !== 'DIA' && valor.precision !== 'INSTANTE') ||
            typeof valor.fecha !== 'string' || errorDeclaracionFechaVentaLibre(valor, a.fecha)) {
          motivos.push('DECLARACION_VENTA_LIBRE_INVALIDA'); continue
        }
        valores.push(valor)
      } catch { motivos.push('DECLARACION_VENTA_LIBRE_INVALIDA') }
    }
    if (motivos.length || new Set(valores.map(v => JSON.stringify(v))).size !== 1) {
      motivos.push('DECLARACION_VENTA_LIBRE_NO_CONCILIADA')
      tiempo = { tipo: 'DESCONOCIDO' }
    } else {
      const v = valores[0]
      tiempo = { tipo: 'DECLARADO', dia: v.fecha, ...(v.hora ? { hora: v.hora } : {}) }
    }
  } else if (p.occurredAt) {
    // NORMAL es clasificación de transporte, no certificación física. Conservar
    // el instante original separado y atribuir solo el minuto declarado.
    if (!iso(p.occurredAt) || !iso(p.serverReceivedAt) || +p.serverReceivedAt! !== +p.fecha ||
        +p.occurredAt > +p.serverReceivedAt! || (p.capturedAt && (!iso(p.capturedAt) || +p.capturedAt > +p.serverReceivedAt!)) ||
        p.clasificacionTemporal === 'SOSPECHOSA') {
      motivos.push('CAPTURA_TEMPORAL_REVISAR')
      tiempo = { tipo: 'DESCONOCIDO' }
    } else {
      const local = new Date(+p.occurredAt - 18_000_000).toISOString()
      tiempo = { tipo: 'DECLARADO', dia: local.slice(0, 10), hora: local.slice(11, 16) }
    }
  } else if (p.clasificacionTemporal === 'SOSPECHOSA' || (p.capturedAt && (!iso(p.capturedAt) || !p.serverReceivedAt || +p.capturedAt > +p.serverReceivedAt))) {
    motivos.push('CAPTURA_TEMPORAL_REVISAR')
    tiempo = { tipo: 'DESCONOCIDO' }
  } else {
    tiempo = { tipo: 'CONVENCIONAL', dia: diaColombia(p.fecha) }
  }
  return {
    motivos, procedencia,
    lineas: p.items.filter(i => i.cantEntrega + i.cantRegaloEntrega > 0).map(i => ({
      producto: i.producto,
      hecho: { identidad: JSON.stringify(['nacimiento', p.id]), cantidad: i.cantEntrega + i.cantRegaloEntrega,
        cantidadRegalo: i.cantRegaloEntrega, tiempo } satisfies HechoEntrega630,
    })),
  }
}
