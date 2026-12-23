// #1029 HU-03-B (decisiones del dueño 22-dic) — corregir el inventario al revisar un caso del cierre.
// - El ajuste entra en el primer día sin cerrar posterior al día del caso (hoy si aún no cierras, mañana si ya
//   cerraste). El cierre guardado nunca cambia.
// - Un caso se revisa una sola vez: la primera corrección lo marca revisado con una actualización condicional.
// - Si el ajuste quedó mal, un administrador agrega otra línea por la diferencia (`corrigeAId`); nada se borra.
import type { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { dateRangeForDay, dayInBogota, todayInBogota } from './date-helpers'
import { ACCION_CASO_INVENTARIO_CIERRE, TIPO_CASO_INVENTARIO, type DatosCasoInventario } from './casos-inventario'

export class AjusteInventarioError extends Error {
  constructor(readonly code: 'CASO_NO_ENCONTRADO' | 'CASO_SIN_DATOS' | 'CASO_YA_REVISADO' | 'CASO_SIN_REVISAR' | 'AJUSTE_A_CORREGIR_INVALIDO' | 'SIN_DIA_ABIERTO') {
    super(code)
  }
}

const siguienteDia = (d: string) => dayInBogota(dateRangeForDay(d).lt)

export interface RegistrarAjuste {
  casoId: string
  cantidad: number
  motivo: string
  usuarioId: string
  usuarioNombre: string
  corrigeAId?: string | null
  offlineId?: string | null
}

export async function registrarAjusteInventario(tx: Prisma.TransactionClient, p: RegistrarAjuste) {
  if (p.offlineId) {
    const previo = await tx.ajusteInventario.findUnique({ where: { offlineId: p.offlineId } })
    if (previo) return { ajuste: previo, deduped: true }
  }
  const caso = await tx.responsibilityCase.findUnique({ where: { id: p.casoId }, select: { id: true, tipo: true, estado: true, descripcion: true } })
  if (!caso || caso.tipo !== TIPO_CASO_INVENTARIO) throw new AjusteInventarioError('CASO_NO_ENCONTRADO')
  const h = await tx.historial.findFirst({
    where: { entidad: 'ResponsibilityCase', registroId: caso.id, accion: ACCION_CASO_INVENTARIO_CIERRE }, select: { datos: true },
  })
  if (!h) throw new AjusteInventarioError('CASO_SIN_DATOS')
  const datos = JSON.parse(h.datos) as DatosCasoInventario

  if (p.corrigeAId) {
    const anterior = await tx.ajusteInventario.findUnique({ where: { id: p.corrigeAId }, select: { casoId: true } })
    if (!anterior || anterior.casoId !== caso.id) throw new AjusteInventarioError('AJUSTE_A_CORREGIR_INVALIDO')
    if (caso.estado === 'ABIERTA' || caso.estado === 'EN_INVESTIGACION') throw new AjusteInventarioError('CASO_SIN_REVISAR')
  } else {
    // Una sola revisión por caso: solo un ABIERTO/EN_INVESTIGACION pasa a revisado, aunque lleguen dos a la vez.
    const nota = `Revisado por ${p.usuarioNombre}: conteo corregido ${p.cantidad > 0 ? '+' : '−'}${Math.abs(p.cantidad)} («${p.motivo}»)`
    const marcado = await tx.responsibilityCase.updateMany({
      where: { id: caso.id, estado: { in: ['ABIERTA', 'EN_INVESTIGACION'] } },
      data: { estado: 'RESUELTA_SIN_CARGO', resueltoPorId: p.usuarioId, resueltoAt: new Date(), descripcion: `${caso.descripcion} ${nota}`.slice(0, 2000) },
    })
    if (marcado.count !== 1) throw new AjusteInventarioError('CASO_YA_REVISADO')
  }

  // Primer día sin cerrar después del día del caso, con el lock del cierre de ese día para no cruzarse con él.
  const hoy = todayInBogota()
  const limite = siguienteDia(hoy)
  let dia = siguienteDia(datos.dia)
  for (;;) {
    if (dia > limite) throw new AjusteInventarioError('SIN_DIA_ABIERTO')
    const inicio = dateRangeForDay(dia).gte
    await acquireAdvisoryLockTx(tx, 'CIERRE', inicio.toISOString())
    if (!(await tx.cierreDia.findUnique({ where: { fecha: inicio }, select: { id: true } }))) break
    dia = siguienteDia(dia)
  }

  const ajuste = await tx.ajusteInventario.create({
    data: {
      dia: dateRangeForDay(dia).gte, producto: datos.producto, cantidad: p.cantidad, motivo: p.motivo, casoId: caso.id,
      corrigeAId: p.corrigeAId ?? null, creadoPorId: p.usuarioId, offlineId: p.offlineId ?? null,
    },
  })
  await tx.historial.create({
    data: {
      entidad: 'AjusteInventario', registroId: ajuste.id, accion: p.corrigeAId ? 'CORRECCION_AJUSTE' : 'CREATE', usuarioId: p.usuarioId,
      datos: JSON.stringify({ casoId: caso.id, dia, producto: datos.producto, cantidad: p.cantidad, motivo: p.motivo, corrigeAId: p.corrigeAId ?? null }),
    },
  })
  return { ajuste, deduped: false }
}
