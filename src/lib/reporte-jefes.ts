// #1183 — Reporte Jefes del cierre de caja.
//
// Una sola función arma el reporte a partir del cierre GUARDADO (columnas de `CierreDia` + su JSON `reporte`).
// La pantalla y el PDF dibujan este mismo modelo, así que tienen el mismo orden, las mismas cifras y la misma fecha.
// Aquí no se consulta la base ni se recalcula nada del día: solo se presenta lo que quedó guardado al cerrar.
// Formato: el Reporte Jefes aprobado por el PO (3 páginas: caja, ventas y cartera, operación e inventario).
// #1222 fase 2: página 04 «Después del cierre», solo si quien llama pasa la lectura en vivo de esos cobros.

import type { CobroPostCierre, CobrosPostCierre } from '@/lib/cobros-post-cierre'
import { centavosReporte, leerCobrosReporte } from './reporte-jefes-cobros'
import { etiquetaMetodoGasto } from './gastos-medios'

/** Conteos que se piden antes de cerrar (decisión del PO en #1183). `null` en sueltas = no se informaron. */
export interface ConteosReporteJefes {
  tubularesAgua: number
  tubularesHielo: number
  reempaquesAgua: number
  unidadesSueltas: number | null
}

/** Una fila de ventas valorada por precio (misma forma que el dashboard, #883). */
export interface VentaPorPrecioGuardada {
  producto: string
  canal: 'PUNTO' | 'DOMICILIO'
  precio: number
  cantidad: number
  cantidadRegalo?: number
  subtotal: number
}

/** Lo que el cierre guarda para este reporte dentro de `CierreDia.reporte` (sin migración). */
export interface DatosReporteJefesGuardados {
  version: 1
  conteos: ConteosReporteJefes
  /** `null` si no se pudo valorar lo entregado al cerrar; el reporte lo dice en vez de inventar cifras. */
  ventasPorPrecio: VentaPorPrecioGuardada[] | null
  /** Unidades entregadas que no se pudieron valorar con un precio verificable. */
  ventasSinPrecio: number
}

export const CAMPOS_CONTEO: ReadonlyArray<{ clave: keyof Omit<ConteosReporteJefes, 'unidadesSueltas'>; etiqueta: string }> = [
  { clave: 'tubularesAgua', etiqueta: 'Tubulares de agua' },
  { clave: 'tubularesHielo', etiqueta: 'Tubulares de hielo' },
  { clave: 'reempaquesAgua', etiqueta: 'Reempaques de agua' },
]

/**
 * #1219: el cierre llegó sin el objeto de conteos. Ninguna versión de la pantalla desde #1183 hace eso (no deja
 * cerrar sin los tres), así que es una pestaña con la versión anterior a #1183: no tiene los campos y no sabe
 * pedirlos. Se le dice que recargue en vez de pedirle conteos que no puede escribir. La pantalla vieja muestra
 * `error.message` tal cual, por eso el mensaje es texto plano y completo.
 */
export const CODIGO_PANTALLA_DESACTUALIZADA = 'PANTALLA_DESACTUALIZADA'
export const MENSAJE_PANTALLA_DESACTUALIZADA =
  'Esta pantalla tiene una versión anterior de la app y no muestra los conteos del Reporte Jefes. ' +
  'Recarga la página (en computador, Ctrl+Shift+R) y vuelve a cerrar. El día no se cerró.'

/** `true` solo si el campo `conteosReporte` no vino en la petición. `null` o un objeto incompleto no cuentan. */
export function faltaObjetoConteos(conteosReporte: unknown): boolean {
  return conteosReporte === undefined
}

export type ResultadoConteos =
  | { ok: true; conteos: ConteosReporteJefes }
  | { ok: false; mensaje: string; campos: Record<string, string> }

const esEnteroNoNegativo = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/**
 * #1183: los tres conteos son obligatorios, enteros y desde 0. Vacío nunca equivale a 0.
 * Las unidades sueltas de reempaque son opcionales (decisión del PO): vacío = «No informadas».
 * No se convierten textos: el cliente manda números; un texto, `null` o un decimal se rechazan.
 */
export function validarConteosReporte(raw: unknown): ResultadoConteos {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const campos: Record<string, string> = {}
  for (const { clave, etiqueta } of CAMPOS_CONTEO) {
    const v = obj[clave]
    if (v === undefined || v === null || v === '') campos[clave] = `Falta: ${etiqueta}`
    else if (!esEnteroNoNegativo(v)) campos[clave] = `${etiqueta}: solo números enteros desde 0`
  }
  const sueltas = obj.unidadesSueltas
  if (sueltas !== undefined && sueltas !== null && sueltas !== '' && !esEnteroNoNegativo(sueltas)) {
    campos.unidadesSueltas = 'Unidades sueltas de reempaque: solo números enteros desde 0'
  }
  const faltan = Object.keys(campos)
  if (faltan.length > 0) {
    const nombres = [...CAMPOS_CONTEO.map((c) => c.clave), 'unidadesSueltas' as const]
      .filter((k) => campos[k])
      .map((k) => k === 'unidadesSueltas' ? 'unidades sueltas de reempaque' : CAMPOS_CONTEO.find((c) => c.clave === k)!.etiqueta.toLowerCase())
    return {
      ok: false,
      mensaje: `Revisa los conteos del Reporte Jefes antes de cerrar: ${nombres.join(', ')}. Si no hay, escribe 0.`,
      campos,
    }
  }
  return {
    ok: true,
    conteos: {
      tubularesAgua: obj.tubularesAgua as number,
      tubularesHielo: obj.tubularesHielo as number,
      reempaquesAgua: obj.reempaquesAgua as number,
      unidadesSueltas: esEnteroNoNegativo(sueltas) ? sueltas : null,
    },
  }
}

/** Cierres guardados antes de #1029 HU-06: «Pago de comisión» se muestra aproximado a la centena; la cifra registrada no cambia. */
export function redondearCentena(valor: number): number {
  return Math.round(valor / 100) * 100
}

// ---------------------------------------------------------------------------------------------------------
// Modelo que dibujan la pantalla y el PDF.

export type TonoReporte = 'ok' | 'mal' | 'aviso' | 'info' | 'neutro'

export interface FilaReporte {
  celdas: string[]
  estilo?: 'subtotal' | 'total'
}

export type BloqueReporte =
  | { tipo: 'destacado'; etiqueta: string; valor: string; detalle?: string }
  | { tipo: 'subtitulo'; texto: string; nota?: string }
  | { tipo: 'tabla'; columnas?: string[]; filas: FilaReporte[] }
  | { tipo: 'aviso'; tono: TonoReporte; texto: string; detalle?: string }
  | { tipo: 'nota'; texto: string }

export interface SeccionReporte {
  numero: '01' | '02' | '03' | '04'
  titulo: string
  subtitulo: string
  bloques: BloqueReporte[]
  /** Cifras breves de página, en el mismo modelo compartido. */
  cifras?: { etiqueta: string; valor: string; detalle?: string }[]
}

export interface ReporteJefes {
  fecha: string
  fechaLarga: string
  horaCierre: string | null
  /** Nombre del archivo PDF, p. ej. `Reporte-Jefes-2026-12-11.pdf`. */
  archivo: string
  /** `false` en cierres guardados antes de #1183: lo que no se registró dice «Sin registrar». */
  conConteos: boolean
  secciones: SeccionReporte[]
  resumen?: ResumenVisualReporte
}

export interface ResumenVisualReporte {
  tarjetas: { etiqueta: string; valor: string; detalle?: string; tono?: TonoReporte }[]
  graficos: { titulo: string; total: number; partes: { etiqueta: string; centavos: number; tono: TonoReporte }[] }[]
}

export const SIN_REGISTRAR = 'Sin registrar'
export const NO_INFORMADAS = 'No informadas'

/** Cierre guardado: columnas de `CierreDia` y su JSON `reporte` tal como quedó. */
export interface CierreGuardadoParaReporte {
  fecha: string
  horaCierre: Date | null
  createdAt: Date
  baseDia: number
  efectivo: number
  gastos: number
  comisiones: number
  fiado: number
  stockIniAgua: number
  prodAgua: number
  stockFinAgua: number
  stockIniHielo: number
  prodHielo: number
  stockFinHielo: number
  stockIniBotellon: number | null
  prodBotellon: number | null
  stockFinBotellon: number | null
  aguaVendida: number
  hieloVendido: number
  botellonVendido: number
  reporte: unknown
}

// Lectura tolerante del JSON guardado: cierres viejos no traen todos los campos.
type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {})
const lista = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : [])
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const n0 = (v: unknown): number => num(v) ?? 0
const txt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function miles(n: number): string {
  return String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}
/** Pesos colombianos sin decimales y sin depender de `Intl` (mismo texto en servidor, pantalla y PDF). */
export function pesos(n: number): string {
  return `${n < 0 ? '−' : ''}$${miles(n)}`
}
export function cantidad(n: number): string {
  return `${n < 0 ? '−' : ''}${miles(n)}`
}

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export function fechaLargaReporte(fecha: string): string {
  const [a, m, d] = fecha.split('-').map(Number)
  const dia = new Date(Date.UTC(a, m - 1, d)).getUTCDay()
  return `${DIAS[dia]} ${d} de ${MESES[m - 1]} de ${a}`
}
function horaBogota(d: Date): string {
  // Hora de Bogotá (UTC−5, sin horario de verano) en formato de 12 horas, sin `Intl`.
  const b = new Date(d.getTime() - 5 * 3_600_000)
  const h = b.getUTCHours()
  const min = String(b.getUTCMinutes()).padStart(2, '0')
  return `${h % 12 === 0 ? 12 : h % 12}:${min} ${h < 12 ? 'a. m.' : 'p. m.'}`
}

const PRODUCTO: Record<string, string> = {
  PACA_AGUA: 'Pacas de agua',
  PACA_HIELO: 'Pacas de hielo',
  BOTELLON: 'Botellón',
  BOLSA_AGUA: 'Bolsa de agua',
  BOLSA_HIELO: 'Bolsa de hielo',
}
const ORDEN_PRODUCTO = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']
const METODO: Record<string, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', TRANSFERENCIA: 'Transferencia', DAVIPLATA: 'Daviplata', BONO: 'Bono',
}
const TURNO: Record<string, string> = { MANANA: 'mañana', TARDE: 'tarde', NOCHE: 'noche', JORNADA: 'jornada completa' }

function leerDatosGuardados(reporte: Obj): DatosReporteJefesGuardados | null {
  const d = obj(reporte.datosReporteJefes)
  if (d.version !== 1) return null
  const c = obj(d.conteos)
  const conteos = validarConteosReporte(c)
  if (!conteos.ok) return null
  const ventas = Array.isArray(d.ventasPorPrecio)
    ? lista(d.ventasPorPrecio).map((v) => ({
      producto: txt(v.producto),
      canal: v.canal === 'PUNTO' ? 'PUNTO' as const : 'DOMICILIO' as const,
      precio: n0(v.precio),
      cantidad: n0(v.cantidad),
      ...(num(v.cantidadRegalo) ? { cantidadRegalo: n0(v.cantidadRegalo) } : {}),
      subtotal: n0(v.subtotal),
    }))
    : null
  return { version: 1, conteos: conteos.conteos, ventasPorPrecio: ventas, ventasSinPrecio: n0(d.ventasSinPrecio) }
}

const lista2 = (a: string[]): string => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} y ${a[a.length - 1]}`)

function totalEntregadoReporte(r: Obj, datos: DatosReporteJefesGuardados | null): number | null {
  if (r.reglaVentas === 'ENTREGA' && num(r.totalVentas) !== null) return num(r.totalVentas)
  return datos?.ventasPorPrecio ? datos.ventasPorPrecio.reduce((t, v) => t + Math.round(v.subtotal * 100), 0) / 100 : null
}
function fechaRegistrada(fecha: string): string {
  const d = new Date(fecha)
  return Number.isFinite(+d) ? `${new Date(+d - 5 * 3600000).toISOString().slice(0, 10)} · ${horaBogota(d)}` : SIN_REGISTRAR
}

function seccionCaja(c: CierreGuardadoParaReporte, r: Obj): SeccionReporte {
  const base = c.baseDia
  const contado = num(r.totalContado)
  const esperado = num(r.efectivoEsperado)
  const diferencia = num(r.diferenciaArqueo) ?? (contado !== null && esperado !== null ? contado - esperado : null)
  const ingresosEfectivo = c.efectivo + n0(r.cobroCarteraEfectivo) + n0(r.abonosDeudaEfectivo)
  const gastosCaja = num(r.gastosCajaCalculados)
  // Antes de #755, el cálculo de caja restaba totalGastos cuando no
  // existía gastosCajaCalculados. Es la regla histórica, no medio inferido.
  const gastoCajaTexto = `− ${pesos(gastosCaja ?? c.gastos)}`
  const salariosEfectivo = n0(r.salariosEfectivo)
  const bloques: BloqueReporte[] = []
  bloques.push(contado === null
    ? { tipo: 'destacado', etiqueta: 'Efectivo que queda sin la base', valor: SIN_REGISTRAR, detalle: 'Este cierre no tiene el conteo del efectivo.' }
    : {
      tipo: 'destacado', etiqueta: 'Efectivo que queda sin la base', valor: pesos(contado - base),
      detalle: `${pesos(contado)} contados menos ${pesos(base)} de base que se queda en la empresa.`,
    })
  const filas: FilaReporte[] = [
    { celdas: ['Base de caja que se queda en la empresa', pesos(base)] },
    { celdas: ['Ingresos en efectivo', pesos(ingresosEfectivo)] },
    { celdas: ['Gastos de caja', gastoCajaTexto] },
    { celdas: ['Comisiones pagadas en efectivo', `− ${pesos(c.comisiones)}`] },
  ]
  if (salariosEfectivo > 0) filas.push({ celdas: ['Sueldos pagados en efectivo', `− ${pesos(salariosEfectivo)}`] })
  filas.push(
    { celdas: ['Efectivo esperado con base', esperado === null ? SIN_REGISTRAR : pesos(esperado)], estilo: 'subtotal' },
    { celdas: ['Efectivo contado con base', contado === null ? SIN_REGISTRAR : pesos(contado)] },
    { celdas: ['Efectivo esperado sin base', esperado === null ? SIN_REGISTRAR : pesos(esperado - base)] },
    { celdas: ['Efectivo contado sin base', contado === null ? SIN_REGISTRAR : pesos(contado - base)] },
  )
  bloques.push({ tipo: 'subtitulo', texto: 'Así se concilió la caja' }, { tipo: 'tabla', filas })
  if (gastosCaja === null) bloques.push({ tipo: 'nota', texto: 'Regla anterior: se restaba el total de gastos; este cierre no guardó el medio por separado.' })
  else if (n0(r.gastosSinMedio) !== 0) bloques.push({ tipo: 'nota', texto: `La resta guardada incluye ${pesos(n0(r.gastosSinMedio))} de gastos sin medio registrado.` })
  if (n0(r.gastosFueraDeCaja) !== 0) bloques.push({ tipo: 'nota', texto: `Fuera de caja: ${pesos(n0(r.gastosFueraDeCaja))}; incluidos en gastos totales, no en el efectivo.` })
  if (diferencia === null || esperado === null) {
    bloques.push({ tipo: 'aviso', tono: 'neutro', texto: 'DIFERENCIA: SIN REGISTRAR', detalle: 'Este cierre se guardó antes de separar el efectivo esperado; no se recalcula.' })
  } else if (diferencia < 0) {
    bloques.push({ tipo: 'aviso', tono: 'mal', texto: `FALTANTE POR CONCILIAR ${pesos(-diferencia)}`, detalle: 'Diferencia entre el efectivo contado y el esperado, los dos con la base.' })
  } else if (diferencia > 0) {
    bloques.push({ tipo: 'aviso', tono: 'aviso', texto: `SOBRANTE POR CONCILIAR ${pesos(diferencia)}`, detalle: 'Diferencia entre el efectivo contado y el esperado, los dos con la base.' })
  } else {
    bloques.push({ tipo: 'aviso', tono: 'ok', texto: 'LA CAJA CUADRA $0' })
  }
  const gastos = lista(r.gastosDelDia)
  bloques.push({ tipo: 'subtitulo', texto: 'Detalle de gastos' })
  if (gastos.length > 0) {
    bloques.push({
      tipo: 'tabla', columnas: ['Gasto', 'Medio', 'Valor'],
      filas: [
        ...gastos.map((g) => ({ celdas: [txt(g.descripcion) || txt(g.categoria) || 'Gasto', etiquetaMetodoGasto(txt(g.metodoPago)), pesos(n0(g.monto))] })),
        { celdas: ['Total de gastos', '', pesos(c.gastos)], estilo: 'total' as const },
      ],
    })
  } else {
    const porCategoria = lista(r.gastosPorCategoria)
    bloques.push(porCategoria.length > 0
      ? {
        tipo: 'tabla',
        filas: [
          ...porCategoria.map((g) => ({ celdas: [txt(g.categoria) || 'Gasto', pesos(n0(g.total))] })),
          { celdas: ['Total de gastos', pesos(c.gastos)], estilo: 'total' as const },
        ],
      }
      : { tipo: 'nota', texto: c.gastos > 0 ? `Total de gastos ${pesos(c.gastos)}; este cierre no guardó el detalle.` : 'Sin gastos este día.' })
  }
  return { numero: '01', titulo: 'Reporte Jefes', subtitulo: '01 · Cierre de caja', bloques }
}

function estadoConfirmacionReporte(estado: string | null): string {
  return estado === 'CONFIRMADO' ? 'Confirmado' : estado === 'DISCREPANTE' ? 'Discrepante' : estado === 'REPORTADO' ? 'Reportado' : 'Sin verificar'
}
function seccionVentas(c: CierreGuardadoParaReporte, r: Obj, datos: DatosReporteJefesGuardados | null, resumen: ResumenVisualReporte): SeccionReporte {
  const bloques: BloqueReporte[] = []
  const d = obj(r.desgloseCobros)
  const evidencia = leerCobrosReporte(d)
  const valorEntregado = totalEntregadoReporte(r, datos)
  bloques.push({ tipo: 'destacado', etiqueta: 'Valor entregado', valor: valorEntregado === null ? SIN_REGISTRAR : pesos(valorEntregado), detalle: datos && datos.ventasSinPrecio > 0 ? `Valor guardado; ${cantidad(datos.ventasSinPrecio)} unidades no tienen precio verificable.` : 'Valor guardado; no equivale al dinero cobrado hoy.' })
  const composicion = resumen.graficos.find(g => g.titulo === 'Cómo quedó lo entregado')
  // Las tarjetas/gráficas se aprobaron como presentación de pantalla.
  // El PDF contiene los mismos datos, sin duplicar todo el resumen visual.
  if (composicion) bloques.push({ tipo: 'subtitulo', texto: composicion.titulo },
    { tipo: 'tabla', filas: [...composicion.partes.map(p => ({ celdas: [p.etiqueta, pesos(p.centavos / 100)] })), { celdas: ['Total entregado', pesos(composicion.total / 100)], estilo: 'total' }] })
  bloques.push({ tipo: 'subtitulo', texto: 'Medios de pago al cierre (registrados)' })
  if (Object.keys(d).length > 0) {
    const parte = (p: Obj) => [pesos(n0(p.efectivo)), pesos(n0(p.digital)), pesos(n0(p.total))]
    const ventasHoy = obj(d.ventasHoy)
    const anteriores = obj(d.fiadosAnteriores)
    const abonos = obj(d.abonos)
    // #885: cierres con «Entregado hoy» separan los pagos por adelantado (producto que aún no sale).
    const anticipos = d.anticipos === undefined ? null : obj(d.anticipos)
    const filas: FilaReporte[] = [
      { celdas: [anticipos ? 'Cobro de lo entregado hoy' : 'Ventas cobradas del día', ...parte(ventasHoy)] },
      ...(anticipos && n0(anticipos.total) !== 0 ? [{ celdas: ['Pagos por adelantado (aún no sale)', ...parte(anticipos)] }] : []),
      { celdas: ['Fiados de días anteriores', ...parte(anteriores)] },
    ]
    if (n0(abonos.total) !== 0) filas.push({ celdas: ['Abonos de cartera', ...parte(abonos)] })
    filas.push({ celdas: ['Total registrado (incluye por verificar)', pesos(n0(d.efectivo)), pesos(n0(d.digital)), pesos(n0(d.total))], estilo: 'total' })
    bloques.push({ tipo: 'tabla', columnas: ['Concepto', 'Efectivo', 'Digital', 'Total'], filas })
    const porMetodo = new Map<string, number>()
    for (const p of [ventasHoy, ...(anticipos ? [anticipos] : []), anteriores, abonos]) {
      for (const [m, v] of Object.entries(obj(p.porMetodo))) porMetodo.set(m, (porMetodo.get(m) ?? 0) + n0(v))
    }
    const digitales = [...porMetodo.entries()].filter(([, v]) => v !== 0).map(([m, v]) => `${METODO[m] ?? m} ${pesos(v)}`)
    if (digitales.length > 0) bloques.push({ tipo: 'nota', texto: `Digital registrado: ${digitales.join(' · ')}. No acredita confirmación ni hace parte del efectivo contado.` })
  } else {
    bloques.push({ tipo: 'nota', texto: 'Este cierre no guardó el desglose por medio de pago.' })
  }
  if (evidencia) {
    bloques.push({ tipo: 'subtitulo', texto: 'Pagos confirmados del día' },
      { tipo: 'tabla', filas: [
        { celdas: ['Efectivo confirmado', pesos(evidencia.efectivo / 100)] },
        { celdas: ['Digital confirmado', pesos(evidencia.digital / 100)] },
        { celdas: ['Total de pagos confirmados', pesos(evidencia.confirmado / 100)], estilo: 'total' },
        { celdas: ['Digital sin confirmar (incluye discrepantes)', pesos(evidencia.pendienteDigital / 100)] },
        { celdas: ['Efectivo sin verificar', pesos(evidencia.pendienteEfectivo / 100)] },
      ] }, { tipo: 'nota', texto: 'Solo pagos del día: otros abonos y ajustes se informan aparte. El bono aplica crédito anterior, no dinero nuevo.' })
    if (evidencia.pendienteDigital !== 0 || evidencia.pendienteEfectivo !== 0) {
      bloques.push({ tipo: 'aviso', tono: 'aviso', texto: 'PAGOS SIN VERIFICAR', detalle: 'Los reportados y discrepantes no forman parte de pagos confirmados.' })
    }
  } else {
    bloques.push({ tipo: 'nota', texto: 'Confirmación por pago: Sin registrar. El total registrado no prueba que todo llegó.' })
  }
  if (num(r.bono) !== null && n0(r.bono) !== 0) bloques.push({ tipo: 'nota', texto: `Bono aplicado: ${pesos(n0(r.bono))}. Crédito anterior, no dinero recibido hoy.` })
  const porConfirmar = obj(r.porConfirmar)
  const hoy = lista(porConfirmar.detalleHoy)
  const anteriores = lista(porConfirmar.detalleDiasPrevios)
  if (evidencia) {
    // Una fila por pago, aunque se aplicara a más de un origen.
    const porPago = new Map<string, { fecha: string; cliente: string; numero: number | null; metodo: string; estado: string; centavos: number }>()
    for (const f of evidencia.filas.filter(f => f.confirmacion !== 'CONFIRMADO')) {
      const previo = porPago.get(f.id)
      porPago.set(f.id, { fecha: f.fecha, cliente: f.cliente, numero: f.pedidoNumero, metodo: f.metodo, estado: estadoConfirmacionReporte(f.confirmacion), centavos: (previo?.centavos ?? 0) + Math.round(f.monto * 100) })
    }
    bloques.push({ tipo: 'subtitulo', texto: 'Pagos de hoy por verificar' })
    bloques.push(porPago.size ? { tipo: 'tabla', columnas: ['Pedido', 'Cliente o negocio', 'Medio', 'Registrado', 'Estado', 'Valor'], filas: [...porPago.values()].map(f => ({ celdas: [f.numero === null ? SIN_REGISTRAR : `#${f.numero}`, f.cliente, METODO[f.metodo] ?? f.metodo, fechaRegistrada(f.fecha), f.estado, pesos(f.centavos / 100)] })) } : { tipo: 'nota', texto: 'No hay pagos de dinero sin verificar registrados hoy.' })
  } else if (n0(porConfirmar.total) > 0) {
    bloques.push({ tipo: 'aviso', tono: 'info', texto: `PAGOS REPORTADOS POR CONFIRMAR: ${pesos(n0(porConfirmar.total))} EN ${n0(porConfirmar.count)} MOVIMIENTOS`, detalle: 'Este total histórico puede incluir bonos; no equivale a dinero nuevo.' })
    if (hoy.length) bloques.push({ tipo: 'tabla', columnas: ['Pedido', 'Cliente o negocio', 'Medio', 'Valor'], filas: hoy.map(f => ({ celdas: [num(f.numero) === null ? SIN_REGISTRAR : `#${n0(f.numero)}`, txt(f.cliente) || SIN_REGISTRAR, METODO[txt(f.metodo)] ?? txt(f.metodo), pesos(n0(f.monto))] })) })
  }
  if (n0(porConfirmar.diasPreviosCount) > 0) {
    bloques.push({ tipo: 'aviso', tono: 'neutro', texto: `De días anteriores: ${n0(porConfirmar.diasPreviosCount)} reportados por ${pesos(n0(porConfirmar.diasPreviosTotal))}`, detalle: 'No son cobros de hoy; el total incluye los medios que se guardaron, incluso créditos. Se muestran hasta 50 movimientos.' })
    if (anteriores.length) bloques.push({ tipo: 'tabla', columnas: ['Pedido', 'Cliente o negocio', 'Medio', 'Registrado', 'Valor'], filas: anteriores.map(f => ({ celdas: [num(f.numero) === null ? SIN_REGISTRAR : `#${n0(f.numero)}`, txt(f.cliente) || SIN_REGISTRAR, METODO[txt(f.metodo)] ?? txt(f.metodo), txt(f.fecha) ? fechaRegistrada(txt(f.fecha)) : SIN_REGISTRAR, pesos(n0(f.monto))] })) })
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Fiados de entregas del día' })
  const fiados = lista(r.fiadosDelDia)
  if (fiados.length > 0) {
    bloques.push({
      tipo: 'tabla', columnas: ['N.º', 'Cliente o negocio', 'Saldo'],
      filas: [
        ...fiados.map((f) => ({ celdas: [`#${n0(f.numero)}`, [txt(f.cliente), txt(f.clienteDe)].filter(Boolean).join(' · ') || '—', pesos(n0(f.saldo))] })),
        { celdas: ['', 'Total de fiados', pesos(c.fiado)], estilo: 'total' as const },
      ],
    })
  } else {
    bloques.push({ tipo: 'nota', texto: c.fiado > 0 ? `Total de fiados ${pesos(c.fiado)}; este cierre no guardó la lista.` : 'No quedaron fiados de las entregas del día.' })
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Cobros de deudas anteriores', nota: '(ya incluidos en lo registrado)' })
  if (evidencia) {
    const cartera = evidencia.filas.filter(f => f.origen === 'CARTERA')
    bloques.push(cartera.length ? { tipo: 'tabla', columnas: ['Pedido', 'Cliente o negocio', 'Medio', 'Estado', 'Valor'], filas: [
      ...cartera.map(f => ({ celdas: [f.pedidoNumero === null ? SIN_REGISTRAR : `#${f.pedidoNumero}`, f.cliente, METODO[f.metodo] ?? f.metodo, estadoConfirmacionReporte(f.confirmacion), pesos(f.monto)] })),
      { celdas: ['', 'Total registrado', '', '', pesos(evidencia.cartera / 100)], estilo: 'total' },
    ] } : { tipo: 'nota', texto: 'No hubo pagos aplicados a deudas anteriores.' })
    if (evidencia.aproximado) bloques.push({ tipo: 'nota', texto: 'Algunas fechas son aproximadas por evidencia de entrega incompleta; no se reconstruyen.' })
  } else bloques.push({ tipo: 'nota', texto: `Total registrado ${num(obj(d.fiadosAnteriores).total) === null ? SIN_REGISTRAR : pesos(n0(obj(d.fiadosAnteriores).total))}; el detalle por pago no se guardó.` })

  bloques.push({ tipo: 'subtitulo', texto: 'Abonos de pedidos anteriores' })
  const abonos = lista(obj(r.abonosDelDia).abonos)
  if (abonos.length > 0) {
    const total = abonos.reduce((s, a) => s + (txt(a.metodo) === 'BONO' ? 0 : Math.round((n0(a.monto) - n0(a.corregido)) * 100)), 0) / 100
    bloques.push({
      tipo: 'tabla', columnas: ['N.º', 'Cliente o negocio', 'Medio', 'Valor'],
      filas: [
        ...abonos.map((a) => ({
          celdas: [num(a.pedidoNumero) !== null ? `#${n0(a.pedidoNumero)}` : txt(a.numero) || '—', txt(a.cliente) || '—', txt(a.metodo) === 'BONO' ? 'Bono (crédito, no dinero)' : METODO[txt(a.metodo)] ?? txt(a.metodo), pesos(n0(a.monto) - n0(a.corregido))],
        })),
        { celdas: ['', 'Total de abonos', '', pesos(total)], estilo: 'total' as const },
      ],
    })
    bloques.push({ tipo: 'nota', texto: 'Abonos independientes y saldo a favor registrado: no suman a las ventas del día. Los bonos no entran al total de dinero y los ajustes se informan aparte.' })
  } else {
    bloques.push({ tipo: 'nota', texto: Array.isArray(obj(r.abonosDelDia).abonos) ? 'No hubo abonos independientes registrados.' : 'Abonos independientes: Sin registrar.' })
  }
  if (num(obj(d.abonos).total) !== null) bloques.push({ tipo: 'nota', texto: `Abonos y ajustes netos: ${pesos(n0(obj(d.abonos).total))} (ya incluidos en el total registrado).` })
  const correcciones = lista(obj(r.abonosDelDia).correcciones)
  bloques.push({ tipo: 'subtitulo', texto: 'Correcciones y devoluciones' })
  bloques.push(correcciones.length ? { tipo: 'tabla', columnas: ['Referencia', 'Cliente', 'Medio', 'Motivo', 'Importe'], filas: correcciones.map(a => ({ celdas: [txt(a.abonoNumero) || txt(a.numero) || SIN_REGISTRAR, txt(a.cliente) || SIN_REGISTRAR, txt(a.metodo) === 'BONO' ? 'Bono (crédito, no dinero)' : METODO[txt(a.metodo)] ?? SIN_REGISTRAR, txt(a.motivo) || SIN_REGISTRAR, num(a.monto) === null ? SIN_REGISTRAR : pesos(n0(a.monto))] })) } : { tipo: 'nota', texto: Array.isArray(obj(r.abonosDelDia).correcciones) ? 'No se registraron correcciones.' : SIN_REGISTRAR })

  bloques.push({ tipo: 'subtitulo', texto: 'Ventas por precio y producto' })
  const ventas = datos?.ventasPorPrecio ?? null
  if (!datos || ventas === null) {
    bloques.push({ tipo: 'nota', texto: `${SIN_REGISTRAR}: este cierre no guardó las ventas por precio.` })
  } else if (ventas.length === 0) {
    bloques.push({ tipo: 'nota', texto: 'No hubo unidades vendidas con precio este día.' })
  } else {
    const grupos = new Map<string, { producto: string; precio: number; cantidad: number; regalo: number; subtotal: number }>()
    for (const v of ventas) {
      const k = `${v.producto}|${v.precio}`
      const g = grupos.get(k) ?? { producto: v.producto, precio: v.precio, cantidad: 0, regalo: 0, subtotal: 0 }
      g.cantidad += v.cantidad
      g.regalo += v.cantidadRegalo ?? 0
      g.subtotal = (Math.round(g.subtotal * 100) + Math.round(v.subtotal * 100)) / 100
      grupos.set(k, g)
    }
    const orden = (p: string) => (ORDEN_PRODUCTO.indexOf(p) === -1 ? 99 : ORDEN_PRODUCTO.indexOf(p))
    const filas = [...grupos.values()].sort((a, b) => orden(a.producto) - orden(b.producto) || a.precio - b.precio)
    let anterior = ''
    const total = filas.reduce((s, f) => s + Math.round(f.subtotal * 100), 0) / 100
    bloques.push({
      tipo: 'tabla', columnas: ['Producto', 'Precio', 'Cant.', 'Valor'],
      filas: [
        ...filas.map((f) => {
          const nombre = f.producto === anterior ? '' : PRODUCTO[f.producto] ?? f.producto
          anterior = f.producto
          return { celdas: [nombre, pesos(f.precio), cantidad(f.cantidad), pesos(f.subtotal)] }
        }),
        { celdas: ['Valor de lo vendido', '', '', pesos(total)], estilo: 'total' as const },
      ],
    })
    const regalos = filas.filter((f) => f.regalo > 0)
    const regalosPorProducto = new Map<string, number>()
    for (const f of regalos) regalosPorProducto.set(f.producto, (regalosPorProducto.get(f.producto) ?? 0) + f.regalo)
    if (regalosPorProducto.size > 0) {
      bloques.push({ tipo: 'nota', texto: `Regalos entregados (sin valor): ${lista2([...regalosPorProducto.entries()].map(([p, n]) => `${cantidad(n)} ${(PRODUCTO[p] ?? p).toLowerCase()}`))}.` })
    }
    if (datos.ventasSinPrecio > 0) {
      bloques.push({ tipo: 'nota', texto: `${cantidad(datos.ventasSinPrecio)} unidades entregadas no tienen un precio verificable y no están en esta tabla.` })
    }
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Punto y domicilio' })
  if (!datos || ventas === null) {
    bloques.push({ tipo: 'nota', texto: `${SIN_REGISTRAR}: este cierre no guardó las ventas por canal.` })
  } else if (ventas.length === 0) {
    bloques.push({ tipo: 'nota', texto: 'No hubo unidades vendidas con precio este día.' })
  } else {
    const canal = (k: 'PUNTO' | 'DOMICILIO') => {
      const del = ventas.filter((v) => v.canal === k)
      const u = (p: string) => del.filter((v) => v.producto === p).reduce((s, v) => s + v.cantidad + (v.cantidadRegalo ?? 0), 0)
      const bolsas = u('BOLSA_AGUA') + u('BOLSA_HIELO')
      const valor = del.reduce((s, v) => s + Math.round(v.subtotal * 100), 0) / 100
      return { agua: u('PACA_AGUA'), hielo: u('PACA_HIELO'), botellon: u('BOTELLON'), bolsas, valor }
    }
    const p = canal('PUNTO')
    const dmc = canal('DOMICILIO')
    const conBolsas = p.bolsas + dmc.bolsas > 0
    const fila = (nombre: string, v: ReturnType<typeof canal>, estilo?: 'total') => ({
      celdas: [nombre, cantidad(v.agua), cantidad(v.hielo), cantidad(v.botellon), ...(conBolsas ? [cantidad(v.bolsas)] : []), pesos(v.valor)],
      ...(estilo ? { estilo } : {}),
    })
    const suma = { agua: p.agua + dmc.agua, hielo: p.hielo + dmc.hielo, botellon: p.botellon + dmc.botellon, bolsas: p.bolsas + dmc.bolsas, valor: (Math.round(p.valor * 100) + Math.round(dmc.valor * 100)) / 100 }
    bloques.push({
      tipo: 'tabla', columnas: ['Canal', 'Agua', 'Hielo', 'Botellón', ...(conBolsas ? ['Bolsas'] : []), 'Valor'],
      filas: [fila('Punto', p), fila('Domicilio', dmc), fila('Total', suma, 'total')],
    })
    bloques.push({ tipo: 'nota', texto: 'Unidades entregadas, regalos incluidos; el valor es solo de las unidades con precio.' })
  }
  return { numero: '02', titulo: 'Ventas y cartera', subtitulo: '02 · Cómo se cobraron las entregas y los fiados', bloques, cifras: [
    { etiqueta: 'Cobros de deudas anteriores', valor: num(obj(d.fiadosAnteriores).total) === null ? SIN_REGISTRAR : pesos(n0(obj(d.fiadosAnteriores).total)), detalle: 'Ya incluidos en pagos registrados' },
    { etiqueta: 'Abonos y ajustes netos', valor: num(obj(d.abonos).total) === null ? SIN_REGISTRAR : pesos(n0(obj(d.abonos).total)), detalle: 'Otros movimientos, no duplican pagos' },
  ] }
}

function seccionOperacion(c: CierreGuardadoParaReporte, r: Obj, datos: DatosReporteJefesGuardados | null): SeccionReporte {
  const bloques: BloqueReporte[] = []
  const prod = obj(r.produccion)
  const perdidas = (sufijo: 'Agua' | 'Hielo') => n0(prod[`filtradas${sufijo}`]) + n0(prod[`rotas${sufijo}`]) + n0(prod[`consumoInterno${sufijo}`])
  const ajustes = obj(r.ajustesInventario)
  const marcados = lista(obj(r.inventarioMarcado).marcados)
  type FilaInv = { producto: string; nombre: string; plural: string; ini: number; prod: number; ent: number; perd: number; ajuste: number; fin: number }
  const filasInv: FilaInv[] = [
    { producto: 'PACA_AGUA', nombre: 'Pacas de agua', plural: 'pacas de agua', ajuste: n0(ajustes.agua), ini: c.stockIniAgua, prod: c.prodAgua, ent: c.aguaVendida, perd: perdidas('Agua'), fin: c.stockFinAgua },
    { producto: 'PACA_HIELO', nombre: 'Pacas de hielo', plural: 'pacas de hielo', ajuste: n0(ajustes.hielo), ini: c.stockIniHielo, prod: c.prodHielo, ent: c.hieloVendido, perd: perdidas('Hielo'), fin: c.stockFinHielo },
  ]
  if (c.stockIniBotellon !== null && c.stockFinBotellon !== null) {
    filasInv.push({ producto: 'BOTELLON', nombre: 'Botellones', plural: 'botellones', ajuste: n0(ajustes.botellon), ini: c.stockIniBotellon, prod: c.prodBotellon ?? 0, ent: c.botellonVendido, perd: 0, fin: c.stockFinBotellon })
  }
  const conPerdidas = filasInv.some((f) => f.perd > 0)
  const conAjustes = filasInv.some(f => f.ajuste !== 0)
  const esperadoDe = (f: FilaInv) => {
    const marcado = marcados.find(m => m.producto === f.producto)
    const dif = num(marcado?.diferencia)
    return dif === null ? f.ini + f.prod - f.ent - f.perd + f.ajuste : f.fin - dif
  }
  const negativoDe = (f: FilaInv) => n0(marcados.find(m => m.producto === f.producto)?.negativoPor)
  const negativos: string[] = []
  bloques.push({ tipo: 'subtitulo', texto: 'Inventario al cierre' })
  bloques.push({
    tipo: 'tabla',
    columnas: ['Producto', 'Inicio', 'Produjo', 'Entregó', ...(conPerdidas ? ['Pérdidas'] : []), ...(conAjustes ? ['Ajustes'] : []), 'Esperado', r.inventarioCalculadoV1 === true ? 'Inventario final' : 'Físico', 'Estado'],
    filas: filasInv.map((f) => {
      const esperado = esperadoDe(f)
      return {
        celdas: [f.nombre, cantidad(f.ini), cantidad(f.prod), cantidad(f.ent), ...(conPerdidas ? [cantidad(f.perd)] : []), ...(conAjustes ? [cantidad(f.ajuste)] : []), cantidad(esperado), cantidad(f.fin), f.fin === esperado && negativoDe(f) === 0 ? 'Cuadra' : 'No cuadra'],
      }
    }),
  })
  const faltan: string[] = []
  const sobran: string[] = []
  const cuadran: string[] = []
  for (const f of filasInv) {
    const dif = f.fin - esperadoDe(f)
    if (negativoDe(f) > 0) negativos.push(`${f.nombre}: cálculo bajo cero por ${cantidad(negativoDe(f))}`)
    if (dif < 0) faltan.push(`${cantidad(-dif)} ${f.plural}`)
    else if (dif > 0) sobran.push(`${cantidad(dif)} ${f.plural} de más`)
    else if (negativoDe(f) === 0) cuadran.push(f.plural)
  }
  if (faltan.length + sobran.length + negativos.length === 0) {
    bloques.push({ tipo: 'aviso', tono: 'ok', texto: 'CUADRA: todos los productos' })
  } else {
    const partes = [faltan.length ? `faltan ${lista2(faltan)}` : '', sobran.length ? `hay ${lista2(sobran)}` : '', ...negativos].filter(Boolean)
    bloques.push({ tipo: 'aviso', tono: 'mal', texto: `NO CUADRA: ${partes.join('; ')}`, ...(cuadran.length ? { detalle: `Cuadra: ${lista2(cuadran)}.` } : {}) })
  }
  if (conPerdidas) bloques.push({ tipo: 'nota', texto: 'Pérdidas: filtradas, merma y consumo interno registrados en Producción.' })
  if (conAjustes) bloques.push({ tipo: 'nota', texto: 'Ajustes de inventario guardados al cierre; no se reconstruyen días anteriores.' })

  const com = obj(r.comisionesAuto)
  // #1029 HU-06: los cierres guardados desde el redondeo traen, por persona, lo ENTREGADO y su saldo de redondeo.
  const redondeoDe = (s: Obj): { entregado: number; antes: number; despues: number } | null => {
    const red = obj(s.redondeo)
    if (typeof red.entregado !== 'number') return null
    const u = obj(red.ultimo)
    return { entregado: n0(red.entregado), antes: n0(u.antes), despues: n0(u.despues) }
  }
  const personas = [
    ...lista(com.selladores).map((s) => ({ nombre: txt(s.nombre) || 'Sellador', rol: 'sellador', calculada: n0(s.total), pagada: n0(s.pagado), redondeo: redondeoDe(s) })),
    ...lista(com.repartidores).map((s) => ({ nombre: txt(s.nombre) || 'Repartidor', rol: 'repartidor', calculada: n0(s.total), pagada: n0(s.pagado), redondeo: redondeoDe(s) })),
  ].filter((p) => p.calculada !== 0 || p.pagada !== 0)
  const conRedondeo = personas.some((p) => p.redondeo !== null)
  bloques.push(conRedondeo
    ? { tipo: 'subtitulo', texto: 'Pago de comisión' }
    : { tipo: 'subtitulo', texto: 'Pago de comisión', nota: '(aproximado a la centena más cercana)' })
  if (personas.length > 0) {
    const totalPagado = personas.reduce((s, p) => s + Math.round(p.pagada * 100), 0) / 100
    const totalCalculado = personas.reduce((s, p) => s + Math.round(p.calculada * 100), 0) / 100
    if (conRedondeo) {
      const centavos = (v: number) => Math.round(v * 100)
      const saldoAntes = (v: number) => (centavos(v) > 0 ? `+${pesos(v)} aplicado` : centavos(v) < 0 ? `−${pesos(-v)} descontado` : '')
      const saldoQueda = (v: number) => (centavos(v) > 0 ? `+${pesos(v)} para el próximo` : centavos(v) < 0 ? `−${pesos(-v)} para el próximo` : '')
      // Sin pagos ese día la persona no tiene entregado: se muestra lo pagado (0) y ningún saldo.
      const entregado = (p: (typeof personas)[number]) => (p.redondeo ? p.redondeo.entregado : p.pagada)
      bloques.push({
        tipo: 'tabla', columnas: ['Persona', 'Entregado', 'Comisión exacta', 'Saldo anterior', 'Saldo que queda'],
        filas: [
          ...personas.map((p) => ({ celdas: [`${p.nombre} · ${p.rol}`, pesos(entregado(p)), pesos(p.pagada),
            p.redondeo && p.pagada > 0 ? saldoAntes(p.redondeo.antes) : '', p.redondeo && p.pagada > 0 ? saldoQueda(p.redondeo.despues) : ''] })),
          { celdas: ['Total', pesos(personas.reduce((s, p) => s + centavos(entregado(p)), 0) / 100), pesos(totalPagado), '', ''], estilo: 'total' as const },
        ],
      })
      bloques.push({ tipo: 'nota', texto: `La caja se concilió con lo entregado en efectivo: ${pesos(c.comisiones)}. Las comisiones quedan registradas exactas: ${pesos(totalPagado)}.` })
    } else {
      bloques.push({
        tipo: 'tabla', columnas: ['Persona', 'Pago de comisión', 'Pagada exacta', 'Calculada'],
        filas: [
          ...personas.map((p) => ({ celdas: [`${p.nombre} · ${p.rol}`, pesos(redondearCentena(p.pagada)), pesos(p.pagada), pesos(p.calculada)] })),
          { celdas: ['Total', pesos(personas.reduce((s, p) => s + redondearCentena(p.pagada), 0)), pesos(totalPagado), pesos(totalCalculado)], estilo: 'total' as const },
        ],
      })
      bloques.push({ tipo: 'nota', texto: `La caja se concilió con el pago exacto registrado: ${pesos(c.comisiones)}. «Pago de comisión» solo redondea a la centena para mostrarlo; no cambia lo registrado.` })
    }
    const pendiente = (Math.round(totalCalculado * 100) - Math.round(totalPagado * 100)) / 100
    if (pendiente > 0) bloques.push({ tipo: 'nota', texto: `Quedó comisión calculada sin pagar al cerrar: ${pesos(pendiente)}.` })
  } else {
    bloques.push({ tipo: 'nota', texto: 'No hubo comisiones este día.' })
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Producción por sellador' })
  const producciones = lista(r.producciones)
  if (producciones.length > 0) {
    bloques.push({
      tipo: 'tabla', columnas: ['Sellador', 'Jornada', 'Agua', 'Hielo', 'Bot.'],
      filas: producciones.map((p) => ({ celdas: [txt(p.trabajador) || '—', TURNO[txt(p.turno)] ?? (txt(p.turno).toLowerCase() || '—'), cantidad(n0(p.prodAgua)), cantidad(n0(p.prodHielo)), cantidad(n0(p.botellonesLlenados))] })),
    })
  } else {
    bloques.push({ tipo: 'nota', texto: 'Sin producción registrada este día.' })
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Entregas por repartidor' })
  const repartidores = lista(com.repartidores).filter((p) => n0(p.entregasAgua) + n0(p.entregasHielo) + n0(p.entregasBotellon) > 0)
  if (repartidores.length > 0) {
    bloques.push({
      tipo: 'tabla', columnas: ['Repartidor', 'Agua', 'Hielo', 'Bot.'],
      filas: repartidores.map((p) => ({ celdas: [txt(p.nombre) || '—', cantidad(n0(p.entregasAgua)), cantidad(n0(p.entregasHielo)), cantidad(n0(p.entregasBotellon))] })),
    })
  } else {
    bloques.push({ tipo: 'nota', texto: 'Sin entregas de repartidores registradas este día.' })
  }

  bloques.push({ tipo: 'subtitulo', texto: 'Tubulares y reempaques' })
  const ct = datos?.conteos
  bloques.push({
    tipo: 'tabla',
    filas: [
      { celdas: ['Tubulares de agua', ct ? cantidad(ct.tubularesAgua) : SIN_REGISTRAR] },
      { celdas: ['Tubulares de hielo', ct ? cantidad(ct.tubularesHielo) : SIN_REGISTRAR] },
      { celdas: ['Reempaques de agua', ct ? cantidad(ct.reempaquesAgua) : SIN_REGISTRAR] },
      { celdas: ['Unidades sueltas de reempaque', ct ? (ct.unidadesSueltas === null ? NO_INFORMADAS : cantidad(ct.unidadesSueltas)) : SIN_REGISTRAR] },
    ],
  })
  if (!ct) bloques.push({ tipo: 'nota', texto: 'Este cierre es anterior a los conteos obligatorios. No se pide completarlo.' })
  return { numero: '03', titulo: 'Operación e inventario', subtitulo: '03 · Producción, existencias y comisiones', bloques, cifras: filasInv.map(f => ({ etiqueta: f.nombre, valor: cantidad(f.fin), detalle: `Produjo ${cantidad(f.prod)} · inventario final guardado` })) }
}

const TIPO_POST: Record<CobroPostCierre['tipo'], string> = {
  COBRO_ANTERIOR: 'Cobro',
  VENTA_NUEVA: 'Venta',
  ABONO_CARTERA: 'Abono a factura',
  SALDO_A_FAVOR: 'Sobrante a saldo a favor',
}

/**
 * #1222 fase 2: lo que entró después del cierre, en vivo. No es parte del corte guardado ni lo cambia: el
 * PDF y la pantalla lo muestran tal como está al momento de generarlos. Sin cobros, la sección no aparece.
 */
function seccionDespuesDelCierre(cobros: CobrosPostCierre, hora: string | null): SeccionReporte | null {
  if (cobros.filas.length === 0) return null
  const estado = (f: CobroPostCierre): string => {
    if (f.entrega) return `Entregado a ${f.entrega.encargado} ${horaBogota(new Date(f.entrega.at))}`
    if (!f.esEfectivo) return f.metodo === 'BONO' ? 'Bono, no es dinero' : 'Digital'
    if (f.neto <= 0) return 'Corregido'
    return 'Por entregar'
  }
  const filas: FilaReporte[] = cobros.filas.map((f) => ({
    celdas: [
      `${TIPO_POST[f.tipo]}${f.pedidoNumero != null ? ` #${f.pedidoNumero}` : ''} · ${f.cliente}`,
      `${pesos(f.monto)} ${(METODO[f.metodo] ?? f.metodo).toLowerCase()}`,
      `${f.responsable} · ${horaBogota(new Date(f.registradoAt))}`,
      estado(f),
    ],
  }))
  const t = cobros.totales
  filas.push({ celdas: ['Efectivo después del cierre', pesos(t.efectivo), `Entregado ${pesos(t.entregado)}`, `Por entregar ${pesos(t.porEntregar)}`], estilo: 'total' })
  const bloques: BloqueReporte[] = [{ tipo: 'tabla', columnas: ['Qué fue', 'Monto', 'Lo tiene', 'Entrega'], filas }]
  for (const r of t.porEntregarPorResponsable) {
    bloques.push({ tipo: 'destacado', etiqueta: `Por entregar · ${r.responsable}`, valor: pesos(r.total), detalle: `${r.cantidad} ${r.cantidad === 1 ? 'cobro' : 'cobros'}` })
  }
  if (t.digital > 0) bloques.push({ tipo: 'nota', texto: `Digital ${pesos(t.digital)}: llega a la cuenta, no se entrega en efectivo.` })
  bloques.push({ tipo: 'nota', texto: 'Muestra lo que hay al momento de generar el reporte.' })
  return {
    numero: '04',
    titulo: 'Después del cierre',
    // La hora ya termina en «p. m.»: no se agrega otro punto.
    subtitulo: hora ? `04 · Lo que entró después de las ${hora} No cambia el cierre.` : '04 · Lo que entró después del cierre. No cambia el cierre.',
    bloques,
  }
}

function resumenVisual(c: CierreGuardadoParaReporte, r: Obj, datos: DatosReporteJefesGuardados | null): ResumenVisualReporte {
  const d = obj(r.desgloseCobros), ev = leerCobrosReporte(d)
  const contado = num(r.totalContado), esperado = num(r.efectivoEsperado)
  const diferencia = esperado === null || contado === null ? null : num(r.diferenciaArqueo) ?? contado - esperado
  const valor = totalEntregadoReporte(r, datos)
  const fmt = (n: number | null) => n === null ? SIN_REGISTRAR : pesos(n)
  const tarjetas: ResumenVisualReporte['tarjetas'] = [
    { etiqueta: 'Efectivo sin la base', valor: fmt(contado === null ? null : contado - c.baseDia), detalle: diferencia === null ? 'Diferencia sin registrar' : diferencia === 0 ? 'Caja cuadrada' : `Diferencia ${pesos(diferencia)}`, tono: diferencia === null ? 'neutro' : diferencia === 0 ? 'ok' : 'mal' },
    { etiqueta: 'Valor entregado', valor: fmt(valor), detalle: 'No equivale a cobros de hoy' },
    { etiqueta: 'Pagos confirmados hoy', valor: fmt(ev ? ev.confirmado / 100 : null), detalle: ev ? `Efectivo ${pesos(ev.efectivo / 100)} · digital ${pesos(ev.digital / 100)}; abonos y ajustes aparte` : 'No se guardó confirmación por pago' },
    { etiqueta: 'Fiados del día', valor: pesos(c.fiado), detalle: 'De las entregas del día' },
    { etiqueta: 'Digital sin verificar', valor: fmt(ev ? ev.pendienteDigital / 100 : null), tono: ev && ev.pendienteDigital > 0 ? 'aviso' : 'neutro', detalle: 'Pagos de hoy; no incluye crédito aplicado' },
    { etiqueta: 'Gastos del día', valor: pesos(c.gastos), detalle: `Comisiones en caja ${pesos(c.comisiones)}; gastos de nómina ya incluidos` },
  ]
  const graficos: ResumenVisualReporte['graficos'] = []
  const agregar = (titulo: string, total: number | null, partes: typeof graficos[number]['partes']) => {
    if (total !== null && total > 0 && partes.every(p => p.centavos >= 0) && partes.reduce((s, p) => s + p.centavos, 0) === total) graficos.push({ titulo, total, partes })
  }
  if (ev) {
    agregar('Cómo entraron los pagos confirmados', ev.confirmado, [{ etiqueta: 'Efectivo', centavos: ev.efectivo, tono: 'ok' }, { etiqueta: 'Digital', centavos: ev.digital, tono: 'info' }])
    // Sin evidencia exacta de todos los pedidos ni si se mezclan anticipos previos,
    // no se inventa una composición del valor entregado; solo si el corte concilia.
    if (!ev.aproximado && r.reglaVentas === 'ENTREGA' && datos?.ventasSinPrecio === 0 && n0(r.bono) === 0 && n0(r.totalNotasCredito) === 0) agregar('Cómo quedó lo entregado', centavosReporte(valor), [
      { etiqueta: 'Pagos confirmados del día', centavos: ev.entregaConfirmada, tono: 'ok' },
      { etiqueta: 'Pagos por verificar', centavos: ev.entregaPendiente, tono: 'aviso' },
      { etiqueta: 'Fiado', centavos: centavosReporte(c.fiado) ?? -1, tono: 'neutro' },
    ])
  }
  return { tarjetas, graficos }
}

/**
 * Arma el Reporte Jefes del cierre guardado. No consulta nada ni recalcula el día. `postCierre` (#1222) es la
 * lectura en vivo de lo que entró después; si llega, agrega la sección 04 sin tocar las otras tres.
 */
export function construirReporteJefes(c: CierreGuardadoParaReporte, postCierre?: CobrosPostCierre | null): ReporteJefes {

  const r = obj(c.reporte)
  const datos = leerDatosGuardados(r)
  const resumen = resumenVisual(c, r, datos)
  const hora = c.horaCierre ?? c.createdAt
  const horaTexto = hora ? horaBogota(hora) : null
  const despues = postCierre ? seccionDespuesDelCierre(postCierre, horaTexto) : null
  return {
    fecha: c.fecha,
    fechaLarga: fechaLargaReporte(c.fecha),
    horaCierre: horaTexto,
    archivo: `Reporte-Jefes-${c.fecha}.pdf`,
    conConteos: datos !== null,
    resumen,
    secciones: [seccionCaja(c, r), seccionVentas(c, r, datos, resumen), seccionOperacion(c, r, datos), ...(despues ? [despues] : [])],
  }
}

/** Columnas de `CierreDia` que necesita el reporte (Prisma devuelve `Decimal`; aquí se pasan a número). */
export interface FilaCierreDia {
  fecha: Date
  horaCierre: Date | null
  createdAt: Date
  baseDia: unknown
  efectivo: unknown
  gastos: unknown
  comisiones: unknown
  fiado: unknown
  stockIniAgua: number
  prodAgua: number
  stockFinAgua: number
  stockIniHielo: number
  prodHielo: number
  stockFinHielo: number
  stockIniBotellon: number | null
  prodBotellon: number | null
  stockFinBotellon: number | null
  aguaVendida: number
  hieloVendido: number
  botellonVendido: number
  reporte: unknown
}

export function cierreGuardadoDesdeFila(fila: FilaCierreDia, fechaStr: string): CierreGuardadoParaReporte {
  const reporte = typeof fila.reporte === 'string' ? (() => { try { return JSON.parse(fila.reporte) as unknown } catch { return {} } })() : fila.reporte
  return {
    fecha: fechaStr,
    horaCierre: fila.horaCierre,
    createdAt: fila.createdAt,
    baseDia: n0(fila.baseDia),
    efectivo: n0(fila.efectivo),
    gastos: n0(fila.gastos),
    comisiones: n0(fila.comisiones),
    fiado: n0(fila.fiado),
    stockIniAgua: fila.stockIniAgua,
    prodAgua: fila.prodAgua,
    stockFinAgua: fila.stockFinAgua,
    stockIniHielo: fila.stockIniHielo,
    prodHielo: fila.prodHielo,
    stockFinHielo: fila.stockFinHielo,
    stockIniBotellon: fila.stockIniBotellon,
    prodBotellon: fila.prodBotellon,
    stockFinBotellon: fila.stockFinBotellon,
    aguaVendida: fila.aguaVendida,
    hieloVendido: fila.hieloVendido,
    botellonVendido: fila.botellonVendido,
    reporte,
  }
}
