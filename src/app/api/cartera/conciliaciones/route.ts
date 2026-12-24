import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { apiError } from '@/lib/api-response'
import { exigirAdminConciliacion865, respuestaPrivada865, leerCuerpoConciliacion865, errorConciliacion865 } from '@/lib/fiado-conciliacion-api-865'
import { evidenciaConciliacionSchema865 } from '@/lib/fiado-conciliacion-soportes-865'
import { confirmarRevision865, leerRevision865, versionRevision865 } from '@/lib/fiado-conciliacion-revision-865'

const version = z.string().regex(/^[a-f0-9]{64}$/)
const key = z.string().uuid()
const solicitud = z.discriminatedUnion('accion', [
  z.object({ accion: z.literal('PREVIEW'), evidencia: evidenciaConciliacionSchema865 }).strict(),
  z.object({ accion: z.literal('CONFIRMAR'), evidencia: evidenciaConciliacionSchema865, versionPropuesta: version,
    versionRevision: version, requestKey: key }).strict(),
])

export async function POST(req: NextRequest) {
  const actorId = await exigirAdminConciliacion865()
  if (actorId instanceof Response) return actorId
  try {
    const parsed = solicitud.safeParse(await leerCuerpoConciliacion865(req))
    if (!parsed.success) return apiError('Revise los datos y los tres soportes independientes.', 400)
    const entrada = parsed.data
    if (entrada.accion === 'PREVIEW') {
      const r = await leerRevision865(prisma, actorId, entrada.evidencia)
      if (r.preview.estado !== 'PREVIEW') return respuestaPrivada865({ resultado: r.preview })
      return respuestaPrivada865({ resultado: {
        estado: 'PREVIEW', propuesta: r.preview.propuesta, versionPropuesta: r.preview.version,
        versionRevision: versionRevision865(actorId, r.preview.version, r.soportes),
        facturaOrigenNumero: r.facturaOrigenNumero, facturaDestinoNumero: r.facturaDestinoNumero,
        receptorR1: r.receptor, receptorR2: r.receptorR2, fechaR1: r.preview.fechaR1, fechaR2: r.preview.fechaR2,
        montoR1Centavos: r.preview.entrada.reciboR1.montoCentavos,
        montoR2Centavos: r.preview.entrada.reciboR2.disponibleCentavos,
        metodoR1: r.preview.entrada.reciboR1.metodo, metodoR2: r.preview.entrada.reciboR2.metodo,
      } })
    }
    const resultado = await confirmarRevision865(prisma, actorId, entrada.evidencia,
      entrada.versionPropuesta, entrada.versionRevision, entrada.requestKey)
    return respuestaPrivada865({ resultado })
  } catch (err) { return errorConciliacion865(err) }
}

/** Si se pierde la respuesta, consultar el acto exacto; nunca ejecutar otra vez para averiguarlo. */
export async function GET(req: NextRequest) {
  const actorId = await exigirAdminConciliacion865()
  if (actorId instanceof Response) return actorId
  const parsed = key.safeParse(req.nextUrl.searchParams.get('requestKey'))
  if (!parsed.success) return apiError('La referencia de conciliación no es válida.', 400)
  try {
    const acto = await prisma.fiadoConciliacion.findFirst({
      where: { requestKey: parsed.data, actorId },
      select: { id: true, casoId: true, monto: true, pendienteRevisionR1: true, pendienteRevisionR2: true },
    })
    return respuestaPrivada865({ resultado: acto ? { estado: 'REGISTRADA', conciliacionId: acto.id, casoId: acto.casoId,
      montoCentavos: Math.round(Number(acto.monto) * 100), pendienteRevisionR1Centavos: Math.round(Number(acto.pendienteRevisionR1) * 100), pendienteRevisionR2Centavos: Math.round(Number(acto.pendienteRevisionR2) * 100), ingresoNuevoCentavos: 0 } : { estado: 'NO_ENCONTRADA' } })
  } catch (err) { return errorConciliacion865(err) }
}
