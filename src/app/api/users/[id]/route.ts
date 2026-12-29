import { NextRequest } from 'next/server'
import { resolverCambioTitularPrecios } from '@/lib/permiso-precios'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { UserUpdateSchema } from '@/lib/validators'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { TRABAJADOR_VINCULO_SELECT, VinculoTrabajadorError, vincularUsuarioTrabajador, validarCambioRolConVinculo } from '@/lib/vinculo-usuario-trabajador'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import {
  resolverCambioAutorizador,
  rolPuedeAutorizar,
  MENSAJES_AUTORIZADOR,
  type ErrorAutorizador,
} from '@/lib/autorizador-credito'
import { rolPuedeConfirmarPagos } from '@/lib/confirmador-roles'

/** otras personas activas, con rol válido y con el permiso (para no dejar el sistema sin autorizador). */
async function contarOtrosAutorizadores(
  tx: Pick<typeof prisma, 'user'>,
  excluirId: string,
): Promise<number> {
  return tx.user.count({
    where: {
      id: { not: excluirId },
      activo: true,
      puedeAutorizarExcepcionCredito: true,
      rol: { in: ['ADMIN', 'ASISTENTE'] },
    },
  })
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  try {
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        nombre: true,
        apellido: true,
        rol: true,
        activo: true,
        puedeAutorizarExcepcionCredito: true,
        puedeAutorizarReduccionComercial: true,
        puedeConfirmarPagos: true,
        puedeModificarPrecios: true,
        createdAt: true,
        trabajador: { select: TRABAJADOR_VINCULO_SELECT },
      },
    })
    if (!user) return apiError('Usuario no encontrado', 404)
    return apiSuccess({ user: JSON.parse(JSON.stringify(user)) })
  } catch (_error) {
    return apiError('Error cargando usuario')
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  const adminId = (authResult.user as { id: string }).id

  try {
    const body = await request.json()
    const parsed = UserUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos invalidos', 400, { formErrors: [parsed.error.issues.map(e => e.message).join(', ')] })
    }

    const { username, rol, activo, password, nombre, apellido, puedeAutorizarExcepcionCredito, puedeAutorizarReduccionComercial, puedeConfirmarPagos, puedeModificarPrecios, trabajadorId } = parsed.data

    // FIX F-27a/F-27b: read+check+update DENTRO de tx con optimistic lock.
    // Antes: findUnique (línea 58) + update directo. Dos races:
    //   F-27a: dos admins renombrando dos users al mismo username
    //           casi simultáneo pasaban el check, segundo recibía
    //           P2002 → 500.
    //   F-27b: dos admins editando al mismo user, last-write-wins
    //           silencioso.
    //
    // Ahora: prisma.$transaction con row lock implícito + optimistic
    // locking sobre updatedAt. Errores thrown con prefijo:
    //   USER_USERNAME_TAKEN → 409
    //   USER_MODIFICADO_POR_OTRO_USUARIO → 409
    //   USER_NOT_FOUND → 404
    //   USER_NO_DATA → 400
    const user = await prisma.$transaction(async (tx) => {
      // Si hay cambio de username, validar que no esté tomado
      if (username) {
        const existing = await tx.user.findUnique({ where: { username } })
        if (existing && existing.id !== id) {
          throw new Error('USER_USERNAME_TAKEN')
        }
      }

      const data: Record<string, unknown> = {}
      if (username) data.username = username
      if (rol) data.rol = rol
      if (activo !== undefined) data.activo = activo
      if (password) data.password = await bcrypt.hash(password, 12)
      if (nombre !== undefined) data.nombre = nombre
      if (apellido !== undefined) data.apellido = apellido
      if (puedeAutorizarExcepcionCredito !== undefined) {
        data.puedeAutorizarExcepcionCredito = puedeAutorizarExcepcionCredito
      }
      if (puedeAutorizarReduccionComercial !== undefined) {
        data.puedeAutorizarReduccionComercial = puedeAutorizarReduccionComercial
      }
      if (puedeConfirmarPagos !== undefined) {
        data.puedeConfirmarPagos = puedeConfirmarPagos
      }
      // #1057: se valida más abajo (quién puede darlo o quitarlo) antes de escribir.
      if (puedeModificarPrecios !== undefined) {
        data.puedeModificarPrecios = puedeModificarPrecios
      }

      if (Object.keys(data).length === 0 && trabajadorId === undefined) {
        throw new Error('USER_NO_DATA')
      }

      // Read updatedAt para optimistic lock (+ estado actual para las reglas del autorizador)
      const existingTarget = await tx.user.findUnique({
        where: { id },
        select: { updatedAt: true, rol: true, activo: true, puedeAutorizarExcepcionCredito: true, puedeAutorizarReduccionComercial: true, puedeConfirmarPagos: true, puedeModificarPrecios: true },
      })
      if (!existingTarget) throw new Error('USER_NOT_FOUND')
      // El vínculo inicial no activa ni cambia el rol de una cuenta existente.
      if (trabajadorId !== undefined && ((rol !== undefined && rol !== existingTarget.rol) || (activo !== undefined && activo !== existingTarget.activo))) {
        throw new VinculoTrabajadorError(409, 'VINCULO_REQUIERE_CUENTA_ESTABLE', 'Guarda primero el estado y rol del usuario; después vincula el trabajador.')
      }

      // P0-3: reglas del permiso de autorizar excepciones de crédito. El lock
      // serializa dos cambios simultáneos que podrían dejar el sistema sin autorizador.
      if (rol !== undefined || activo !== undefined || puedeAutorizarExcepcionCredito !== undefined) {
        await acquireAdvisoryLockTx(tx, 'AUTORIZADOR_CREDITO', 'global')
        const otros = await contarOtrosAutorizadores(tx, id)
        const resultado = resolverCambioAutorizador(
          existingTarget,
          { rol, activo, puedeAutorizarExcepcionCredito },
          otros,
        )
        if (resultado.error) throw new Error(`AUTORIZADOR_${resultado.error}`)
        // cambiar a un rol sin derecho quita el permiso
        if (resultado.siguiente.puedeAutorizarExcepcionCredito !== existingTarget.puedeAutorizarExcepcionCredito) {
          data.puedeAutorizarExcepcionCredito = resultado.siguiente.puedeAutorizarExcepcionCredito
        }
      }

      // #451: el permiso de autorizar reducciones comerciales solo lo puede tener un rol de oficina.
      // Dárselo a otro rol es un error; cambiar a un rol sin derecho lo quita (como el de crédito).
      const rolFinal = rol ?? existingTarget.rol
      if (puedeAutorizarReduccionComercial === true && !rolPuedeAutorizar(rolFinal)) {
        throw new Error('AUTORIZADOR_REDUCCION_ROL_NO_PUEDE')
      }
      if (!rolPuedeAutorizar(rolFinal) && existingTarget.puedeAutorizarReduccionComercial) {
        data.puedeAutorizarReduccionComercial = false
      }

      // #406: «Puede confirmar pagos» no se da a un Repartidor (confirmaría lo que él mismo cobra) ni a un Sellador;
      // cambiar a un rol sin derecho lo quita.
      if (puedeConfirmarPagos === true && !rolPuedeConfirmarPagos(rolFinal)) {
        throw new Error('CONFIRMADOR_ROL_NO_PUEDE')
      }
      if (!rolPuedeConfirmarPagos(rolFinal) && existingTarget.puedeConfirmarPagos) {
        data.puedeConfirmarPagos = false
      }

      // #1057: permiso «puede modificar precios». Solo lo da o quita quien ya lo tiene, nunca a sí
      // mismo, solo a Admin/Asistente activos, y el sistema nunca queda sin un titular activo.
      const cambiaPermisoPrecios = puedeModificarPrecios !== undefined && puedeModificarPrecios !== existingTarget.puedeModificarPrecios
      const desactivaTitular = activo === false && existingTarget.activo && existingTarget.puedeModificarPrecios
      if (cambiaPermisoPrecios || desactivaTitular) {
        await acquireAdvisoryLockTx(tx, 'SECUENCIA', 'permiso-precios')
        const actor = await tx.user.findUnique({ where: { id: adminId }, select: { activo: true, puedeModificarPrecios: true } })
        const otrosTitulares = await tx.user.count({ where: { activo: true, puedeModificarPrecios: true, id: { not: id } } })
        if (cambiaPermisoPrecios) {
          if (puedeModificarPrecios === true && rolFinal !== 'ADMIN' && rolFinal !== 'ASISTENTE') {
            throw new Error('PRECIOS_ROL_NO_PUEDE')
          }
          const r = resolverCambioTitularPrecios({
            actorId: adminId,
            actorEsTitular: !!actor && actor.activo && actor.puedeModificarPrecios,
            destinoId: id,
            destinoActivo: activo ?? existingTarget.activo,
            destinoEraTitular: existingTarget.puedeModificarPrecios,
            destinoSeraTitular: puedeModificarPrecios === true,
            otrosTitularesActivos: otrosTitulares,
          })
          if (r.error) throw new Error(`PRECIOS_${r.error}`)
          data.puedeModificarPrecios = puedeModificarPrecios
        }
        const seguiraTitularActivo = Boolean(data.puedeModificarPrecios ?? existingTarget.puedeModificarPrecios) && (activo ?? existingTarget.activo)
        if (existingTarget.puedeModificarPrecios && existingTarget.activo && !seguiraTitularActivo && otrosTitulares === 0) {
          throw new Error('PRECIOS_ULTIMO_TITULAR')
        }
      }

      // Update con condición sobre updatedAt. Si solo cambia el vínculo, no tocar datos/rol del usuario.
      if (Object.keys(data).length > 0) {
        const updateResult = await tx.user.updateMany({
          where: { id, updatedAt: existingTarget.updatedAt },
          data,
        })
        if (updateResult.count === 0) throw new Error('USER_MODIFICADO_POR_OTRO_USUARIO')
      }
      if (rol !== undefined && rol !== existingTarget.rol) {
        await validarCambioRolConVinculo(tx, id, existingTarget.rol, rol)
      }
      if (trabajadorId !== undefined) {
        await vincularUsuarioTrabajador(tx, { usuarioId: id, trabajadorId, actorId: adminId })
      }

      if (activo === false) await tx.sesionActiva.deleteMany({ where: { usuarioId: id } })

      // Re-leer para devolver el estado final
      return tx.user.findUnique({
        where: { id },
        select: { id: true, username: true, nombre: true, apellido: true, rol: true, activo: true, puedeAutorizarExcepcionCredito: true, puedeAutorizarReduccionComercial: true, puedeConfirmarPagos: true, puedeModificarPrecios: true, trabajador: { select: TRABAJADOR_VINCULO_SELECT } },
      })
    })

    if (!user) return apiError('Usuario no encontrado', 404)

    // Un vínculo inicial ya tiene auditoría transaccional; no registrar una edición inexistente.
    if (Object.keys(parsed.data).some(campo => campo !== 'trabajadorId')) {
      logAudit({
        entidad: 'User',
        registroId: user.id,
        accion: 'UPDATE',
        datos: {
          cambios: 'user update',
          resetPassword: !!password,
          puedeAutorizarExcepcionCredito: user.puedeAutorizarExcepcionCredito,
          puedeAutorizarReduccionComercial: user.puedeAutorizarReduccionComercial,
          puedeConfirmarPagos: user.puedeConfirmarPagos,
          puedeModificarPrecios: user.puedeModificarPrecios,
        },
        usuarioId: adminId,
      }).catch(() => {})
    }

    return apiSuccess({ user })
  } catch (error) {
    if (error instanceof VinculoTrabajadorError) return apiError(error.message, error.status, { code: error.code })
    // FIX F-27a/F-27b: mapear errores thrown desde la tx
    if (error instanceof Error) {
      if (error.message === 'USER_USERNAME_TAKEN') {
        return apiError('El nombre de usuario ya esta en uso', 409)
      }
      if (error.message === 'USER_NOT_FOUND') {
        return apiError('Usuario no encontrado', 404)
      }
      if (error.message === 'USER_NO_DATA') {
        return apiError('No hay datos para actualizar', 400)
      }
      if (error.message === 'CONFIRMADOR_ROL_NO_PUEDE') {
        return apiError('Solo un Admin, un Asistente o un Contador puede recibir el permiso de confirmar pagos.', 409)
      }
      if (error.message === 'AUTORIZADOR_REDUCCION_ROL_NO_PUEDE') {
        return apiError('Solo un Admin o un Asistente puede recibir el permiso de autorizar reducciones comerciales.', 409)
      }
      for (const codigo of ['ROL_NO_PUEDE_AUTORIZAR', 'ULTIMO_AUTORIZADOR'] as ErrorAutorizador[]) {
        if (error.message === `AUTORIZADOR_${codigo}`) return apiError(MENSAJES_AUTORIZADOR[codigo], 409)
      }
      const preciosError: Record<string, [string, number]> = {
        PRECIOS_ACTOR_NO_TITULAR: ['Solo quien ya tiene el permiso de modificar precios puede darlo o quitarlo.', 403],
        PRECIOS_AUTOCONCESION: ['Nadie puede darse a sí mismo el permiso de modificar precios.', 403],
        PRECIOS_ULTIMO_TITULAR: ['No se puede quitar el permiso, ni desactivar, a la última persona que puede modificar precios.', 409],
        PRECIOS_DESTINO_INACTIVO: ['No se puede dar el permiso de modificar precios a un usuario inactivo.', 409],
        PRECIOS_ROL_NO_PUEDE: ['Solo un Admin o un Asistente puede recibir el permiso de modificar precios.', 409],
      }
      if (preciosError[error.message]) return apiError(preciosError[error.message][0], preciosError[error.message][1])
      if (error.message === 'USER_MODIFICADO_POR_OTRO_USUARIO') {
        return apiError('El usuario fue modificado por otro admin. Recarga y vuelve a intentar.', 409)
      }
    }
    // Capturar P2002 residual (defensa en profundidad)
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return apiError('El nombre de usuario ya esta en uso', 409)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error updating user:')
    return apiError('Error actualizando usuario')
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  const adminId = (authResult.user as { id: string }).id

  if (id === adminId) {
    return apiError('No puedes desactivarte a ti mismo', 400)
  }

  try {
    const user = await prisma.user.findUnique({ where: { id } })
    if (!user) return apiError('Usuario no encontrado', 404)
    if (!user.activo) return apiError('El usuario ya esta desactivado', 409)

    // P0-3: no dejar el sistema sin ninguna persona que autorice excepciones de crédito.
    await prisma.$transaction(async (tx) => {
      await acquireAdvisoryLockTx(tx, 'AUTORIZADOR_CREDITO', 'global')
      const otros = await contarOtrosAutorizadores(tx, id)
      const resultado = resolverCambioAutorizador(user, { activo: false }, otros)
      if (resultado.error) throw new Error(`AUTORIZADOR_${resultado.error}`)
      await tx.user.update({ where: { id }, data: { activo: false } })
      await tx.sesionActiva.deleteMany({ where: { usuarioId: id } })
    })

    logAudit({
      entidad: 'User',
      registroId: user.id,
      accion: 'DELETE',
      datos: { username: user.username, rol: user.rol },
      usuarioId: adminId,
    }).catch(() => {})

    return apiSuccess({})
  } catch (error) {
    if (error instanceof Error && error.message === 'AUTORIZADOR_ULTIMO_AUTORIZADOR') {
      return apiError(MENSAJES_AUTORIZADOR.ULTIMO_AUTORIZADOR, 409)
    }
    return apiError('Error desactivando usuario')
  }
}
