// #1029 HU-03-B — casos de inventario que abre el cierre cuando no cuadra («cerrar y marcar», decisión del dueño 22-dic).
// Un caso por producto, en la misma lista de revisión del #447 (tipo DISCREPANCIA_INVENTARIO), a nombre del sellador
// del último conteo. Abrirlo no descuenta nada ni cambia el inventario. Los datos para corregir (día, producto, cifras)
// quedan en el Historial del caso con una acción versionada, para no depender del texto.
import type { Prisma } from '@prisma/client'
import type { InventarioCierre } from './inventario-cierre'
import type { ProductoMarcado } from './inventario-cierre-guardar'
import type { ProductoInventario } from './salidas-fabrica'
import type { InventarioUbicaciones, MotivoUbicaciones } from './cierre-inventario-ubicaciones'

export const ACCION_CASO_INVENTARIO_CIERRE = 'CASO_INVENTARIO_CIERRE_V1'
export const TIPO_CASO_INVENTARIO = 'DISCREPANCIA_INVENTARIO'

const NOMBRE: Record<ProductoInventario, string> = { PACA_AGUA: 'agua', PACA_HIELO: 'hielo', BOTELLON: 'botellones' }

export interface DatosCasoInventario {
  dia: string
  producto: ProductoInventario
  diferencia: number
  negativoPor: number
  conteo: number | null
  salidas: number
  entradas: number
  guardado: number | null
  justificacion: string | null
  /** Diferencia aritmética, no evidencia de faltante físico en este corte. */
  diferenciaNoVerificada?: true
  motivosUbicacion?: MotivoUbicaciones[]
}

export function esDiferenciaInventarioNoVerificada(datos:string):boolean {
  try { return JSON.parse(datos)?.diferenciaNoVerificada === true } catch { return false }
}

export function textoCasoInventario(d: Pick<DatosCasoInventario, 'dia' | 'producto' | 'diferencia' | 'negativoPor' | 'justificacion' | 'diferenciaNoVerificada'>): string {
  const cuanto = d.diferenciaNoVerificada
    ? `diferencia del cálculo del cierre ${d.diferencia<0?`−${-d.diferencia}`:d.diferencia>0?`+${d.diferencia}`:'0'}. No confirma un faltante físico${d.negativoPor>0?` (el cálculo dio −${d.negativoPor}; se guardó 0)`:''}`
    : d.negativoPor > 0
    ? `el cálculo dio −${d.negativoPor} y se guardó 0`
    : d.diferencia < 0 ? `faltan ${-d.diferencia}` : `sobran ${d.diferencia}`
  return `Inventario de ${NOMBRE[d.producto]} del ${d.dia}: ${cuanto}.${d.justificacion ? ` Justificación: ${d.justificacion}` : ''}`.slice(0, 1000)
}

export async function abrirCasosInventario(
  tx: Pick<Prisma.TransactionClient, 'responsibilityCase' | 'historial'>,
  p: { fecha: string; marcados: readonly ProductoMarcado[]; inventario: InventarioCierre; justificacion: string | null; ubicaciones?: InventarioUbicaciones },
): Promise<{ casoId: string; producto: ProductoInventario }[]> {
  const casos: { casoId: string; producto: ProductoInventario }[] = []
  for (const m of p.marcados) {
    const inv = p.inventario[m.producto]
    const u=p.ubicaciones?.porProducto[m.producto]
    const afectada=u && (u.enRuta!==0 || u.cargadasSinSalir!==0 || u.motivos.includes('ARRASTRE_ANTERIOR'))
    const diferenciaNoVerificada=afectada && u.diferencia!==m.diferencia
    const datos: DatosCasoInventario = {
      dia: p.fecha, producto: m.producto, diferencia: m.diferencia, negativoPor: m.negativoPor,
      conteo: inv?.conteo ?? null, salidas: inv?.salidas ?? 0, entradas: inv?.entradas ?? 0, guardado: inv?.valor ?? null,
      justificacion: p.justificacion,
      ...(diferenciaNoVerificada ? { diferenciaNoVerificada: true as const, motivosUbicacion: u!.motivos } : {}),
    }
    const caso = await tx.responsibilityCase.create({
      data: {
        tipo: TIPO_CASO_INVENTARIO, trabajadorId: inv?.selladorId ?? null, montoEstimado: null,
        descripcion: textoCasoInventario(datos),
      },
      select: { id: true },
    })
    await tx.historial.create({
      data: { entidad: 'ResponsibilityCase', registroId: caso.id, accion: ACCION_CASO_INVENTARIO_CIERRE, datos: JSON.stringify(datos) },
    })
    casos.push({ casoId: caso.id, producto: m.producto })
  }
  return casos
}
