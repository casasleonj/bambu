// #630. Corrección documental: no es una nueva entrada/salida de mercancía.
// Conserva la carga original, el instante físico, el espejo histórico y la
// autorización administrativa. El Historial es la fuente append-only.
import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { EDICION_CARGA, deltaEdicionCarga } from './edicion-carga'

export const ENTIDAD_CONCILIACION_CARGA = 'EmbarqueCargaConciliacion'
export const filtroEdicionCarga = { tipo: 'AJUSTE_AUTORIZADO' as const, OR: [{ authorization: EDICION_CARGA }, { metadata: { path: ['motivo'], equals: EDICION_CARGA } }] }

export interface CargaDocumental {
  id: string
  createdAt: Date
  productos: { producto: string; cantidad: number }[]
}
export interface FuenteCarga {
  id: string
  estado: string
  pacasAgua: number
  pacasHielo: number
  productos: { producto: string; cargadas: number }[]
  cargas: CargaDocumental[]
  movimientos: { id: string; producto: string; cantidad: number; authorization: string | null; metadata: unknown; createdAt: Date }[]
}
export interface RegistroConciliacion {
  id: string
  registroId: string
  datos: string
  usuarioId: string | null
  fecha: Date
}

export interface CorreccionCarga {
  version: 1
  producto: string
  cargaId: string | null
  fechaEfectiva: string | null
  antes: number
  despues: number
  totalAntes: number
  espejoAntes: number
  evidencia: string
  referencia: string
  huella: string
  huellaEvidencia: string
}
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function interpretar(r: RegistroConciliacion): CorreccionCarga | null {
  try {
    const a = JSON.parse(r.datos) as Partial<CorreccionCarga>
    if (r.usuarioId && a.version === 1 && typeof a.producto === 'string' && (a.cargaId === null || typeof a.cargaId === 'string') &&
        natural(a.antes) && natural(a.despues) && natural(a.totalAntes) && natural(a.espejoAntes) &&
        typeof a.evidencia === 'string' && a.evidencia.trim().length > 0 && typeof a.referencia === 'string' && typeof a.huella === 'string' && typeof a.huellaEvidencia === 'string' &&
        a.totalAntes !== a.espejoAntes &&
        (a.cargaId ? typeof a.fechaEfectiva==='string' && Number.isFinite(Date.parse(a.fechaEfectiva)) && a.despues - a.antes === a.espejoAntes - a.totalAntes && a.antes !== a.despues : a.fechaEfectiva===null && a.antes === a.despues && a.antes === a.totalAntes))
      return a as CorreccionCarga
  } catch { /* evidencia inválida: no la convertimos en hecho físico */ }
  return null
}

export interface CambioDocumental { id: string; producto: string; efectiva: Date; registrada: Date; delta: number; sinEvidencia?: true }

/** Un único lector para fábrica, carga y custodia. La diferencia documental
 * se proyecta en la carga seleccionada, nunca en la fecha de conciliación. */
export function proyectarCarga(e: FuenteCarga, producto: string, registros: RegistroConciliacion[]) {
  const cargas = e.cargas.map(c => {
    const original = c.productos.find(p=>p.producto===producto)?.cantidad ?? 0
    return { cargaId:c.id, fecha:c.createdAt, original, cantidad:original }
  })
  const cambios = e.movimientos.filter(m => m.producto === producto)
  let ajuste = 0
  let invalida = false
  try { for (const m of cambios) ajuste += deltaEdicionCarga(m) } catch { invalida = true }
  const correcciones: CambioDocumental[] = []
  let aceptacionEspejo: CorreccionCarga | undefined
  const aplicadas = new Set<string>()
  for (const r of registros.filter(r => r.registroId === e.id).sort((a,b) => +a.fecha - +b.fecha || a.id.localeCompare(b.id))) {
    const a = interpretar(r)
    if (!a) { invalida = true; continue }
    if (a.producto !== producto) continue
    if (aplicadas.has(a.referencia)) { invalida = true; continue }
    aplicadas.add(a.referencia)
    if (!a.cargaId) { aceptacionEspejo = a; continue }
    const c = cargas.find(c => c.cargaId === a.cargaId)
    if (!c || c.cantidad !== a.antes || c.fecha.toISOString()!==a.fechaEfectiva) { invalida = true; continue }
    c.cantidad = a.despues
    correcciones.push({ id:r.id, producto, efectiva: c.fecha, registrada: r.fecha, delta: a.despues-a.antes })
  }
  const historial = cargas.reduce((s, c) => s+c.cantidad, ajuste)
  const espejo = e.productos.find(p => p.producto === producto)?.cargadas ??
    (e.productos.length || e.cargas.length ? 0 : producto === 'PACA_AGUA' ? e.pacasAgua : producto === 'PACA_HIELO' ? e.pacasHielo : 0)
  // Un cierre de embarque histórico no se reescribe. Su espejo contradictorio
  // se conserva y solo se acepta la cantidad documental verificada exacta.
  const hechos = { cargas, cambios, correcciones, historial, espejo, invalida }
  // Comparar la misma huella completa que autorizó administración. Dos
  // cargas distintas pueden sumar lo mismo; no equivalen como evidencia.
  const aceptado = e.estado === 'CERRADO' && aceptacionEspejo?.totalAntes === historial &&
    aceptacionEspejo.espejoAntes === espejo && aceptacionEspejo.huellaEvidencia === huellaHechos(hechos, true)
  const discrepancia = !!e.cargas.length && historial !== espejo && !aceptado
  return { ...hechos, discrepancia }
}

export async function leerConciliacionesCarga(db: Pick<Prisma.TransactionClient, 'historial'>, ids: string[]): Promise<RegistroConciliacion[]> {
  if (!ids.length) return []
  return db.historial.findMany({ where: { entidad: ENTIDAD_CONCILIACION_CARGA, accion: 'CREATE', registroId: { in: ids } },
    select: { id: true, registroId: true, datos: true, usuarioId: true, fecha: true } })
}

/** Huella de los hechos que la persona verificó, no un número editable. */
type HechosCarga = {
  historial: number; espejo: number; invalida: boolean
  cargas: Array<{ cargaId:string; fecha:Date; original:number; cantidad:number }>
  cambios: FuenteCarga['movimientos']
}
function huellaHechos(proyeccion: HechosCarga, soloProducto = false): string {
  return createHash('sha256').update(JSON.stringify([proyeccion.historial, proyeccion.espejo, proyeccion.invalida,
    proyeccion.cargas.filter(c=>!soloProducto || c.original!==0 || c.cantidad!==0).map(c=>[c.cargaId,c.fecha.toISOString(),c.original,c.cantidad]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))),
    proyeccion.cambios.map(m=>[m.id,m.createdAt.toISOString(),m.cantidad,m.authorization,m.metadata]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))])).digest('hex')
}

export function huellaConciliacion(proyeccion: ReturnType<typeof proyectarCarga>): string { return huellaHechos(proyeccion) }
/** Las cargas de otros productos no invalidan una resolución. La huella
 * de formulario sí incluye toda carga para detectar un destino que cambió. */
export function huellaEvidenciaProducto(proyeccion: ReturnType<typeof proyectarCarga>): string { return huellaHechos(proyeccion,true) }

export function correccionesPreviasAlConteo(correcciones: CambioDocumental[] | undefined, producto: string, corte: string, incluidas?: readonly string[]): number {
  const t = Date.parse(corte)
  return (correcciones ?? []).filter(c => c.producto === producto && +c.efectiva <= t &&
    (incluidas ? !incluidas.includes(c.id) : +c.registrada > t)).reduce((s,c)=>s+c.delta,0)
}

export const seleccionarFuenteCarga = {
  id: true, estado: true, pacasAgua: true, pacasHielo: true,
  productos: { select: { producto: true, cargadas: true, devueltas: true, rotas: true } },
  cargas: { select: { id: true, createdAt: true, productos: { select: { producto: true, cantidad: true } } } },
  movimientos: { where: filtroEdicionCarga, select: { id:true, producto:true, cantidad:true, metadata:true, authorization:true, createdAt:true } },
} satisfies Prisma.EmbarqueSelect

/** Lectura ligera para el historial de Producción: solo conciliaciones cuyo
 * hecho documental cae en el período consultado; no relee ventas ni caja. */
export async function correccionesDocumentalesEnRango(
  db: Pick<Prisma.TransactionClient,'historial'|'embarque'>, desde:Date, hasta:Date,
): Promise<CambioDocumental[]> {
  const registradas=await db.historial.findMany({where:{entidad:ENTIDAD_CONCILIACION_CARGA,accion:'CREATE',fecha:{gte:desde}},
    select:{id:true,registroId:true,datos:true,usuarioId:true,fecha:true}})
  const candidatas=registradas.flatMap(r=>{
    const a=interpretar(r), efectiva=a?.fechaEfectiva ? new Date(a.fechaEfectiva) : null
    return a && efectiva && +efectiva>=+desde && +efectiva<+hasta ? [{r,a,efectiva}] : []
  })
  const ids=[...new Set(candidatas.map(c=>c.r.registroId))]
  if(!ids.length)return []
  const embarques=await db.embarque.findMany({where:{id:{in:ids}},select:seleccionarFuenteCarga})
  const registros=await leerConciliacionesCarga(db,ids)
  const resultado:CambioDocumental[]=[]
  for (const embarqueId of ids) {
    const e=embarques.find(x=>x.id===embarqueId)
    // Igual que movimientoFabrica: una misión cancelada o inexistente no
    // proyecta stock. El asiento de auditoría no es un movimiento físico.
    if(!e || e.estado==='CANCELADO')continue
    const deMision=candidatas.filter(c=>c.r.registroId===embarqueId)
    for(const producto of new Set(deMision.map(c=>c.a.producto))){
      const p=proyectarCarga(e,producto,registros)
      if(p.invalida || p.discrepancia){
        // La reconciliación antes válida perdió respaldo; no usar cantidades
        // viejas para atribuir una diferencia a un turno.
        resultado.push(...deMision.filter(c=>c.a.producto===producto).map(c=>({id:c.r.id,producto,efectiva:c.efectiva,registrada:c.r.fecha,delta:0,sinEvidencia:true as const})))
      }else{
        resultado.push(...p.correcciones.filter(c=>+c.efectiva>=+desde && +c.efectiva<+hasta))
      }
    }
  }
  return resultado
}
