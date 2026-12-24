import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiError, apiSuccess } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { dayInBogota, todayInBogota, startOfDayInBogota } from '@/lib/date-helpers'
import { cargasPorConciliar, conciliarCargaAdmin, ConciliacionCargaError } from '@/lib/conciliar-carga-admin'
import { PRODUCTOS_INVENTARIO } from '@/lib/salidas-fabrica'
const Schema = z.object({
  embarqueId:z.string().min(1),producto:z.enum(PRODUCTOS_INVENTARIO),eleccion:z.enum(['HISTORIAL','REGISTRO']),
  cargaId:z.string().min(1).optional(),evidencia:z.string().trim().min(10).max(500),
  huella:z.string().regex(/^[0-9a-f]{64}$/),referencia:z.string().uuid(),
}).strict()
async function admin() {
  const auth=await requireAuth()
  if(auth instanceof Response) return auth
  return requireRole(ROLES.ADMIN, auth)
}
export async function GET(request:NextRequest) {
  const auth=await admin()
  if(auth instanceof Response) return auth
  const fecha=request.nextUrl.searchParams.get('fecha')??todayInBogota()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)||!Number.isFinite(+startOfDayInBogota(fecha))||dayInBogota(startOfDayInBogota(fecha))!==fecha||fecha>todayInBogota()) return apiError('Fecha inválida.',400)
  try { return apiSuccess({cargas:await cargasPorConciliar(prisma,fecha)}) }
  catch(e) { logger.error({err:e},'Error consultando cargas por conciliar');return apiError('No se pudieron consultar las cargas.') }
}
export async function POST(request:NextRequest) {
  const auth=await admin()
  if(auth instanceof Response) return auth
  const parsed=Schema.safeParse(await request.json().catch(()=>null))
  if(!parsed.success) return apiError('Revisa la carga y la evidencia.',400)
  try {
    return apiSuccess(await prisma.$transaction(tx=>conciliarCargaAdmin(tx,auth.user!.id!,parsed.data),{timeout:15000}))
  } catch(e){
    if(e instanceof ConciliacionCargaError) return apiError(e.message,e.status,{code:'CONCILIACION_CARGA'})
    logger.error({err:e},'Error conciliando carga');return apiError('No se pudo conciliar la carga.')
  }
}
