/**
 * Web Push helper.
 *
 * Wraps the `web-push` library with:
 * - Lazy initialization of VAPID keys (only at first send)
 * - Automatic cleanup of expired subscriptions (410 Gone, 404 Not Found)
 * - Bounded parallelism for fan-out (web-push es una lib sync)
 *
 * VAPID keys config (env vars):
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY  - public key, exposed to browser
 *   VAPID_PRIVATE_KEY             - private key, server-only
 *   VAPID_SUBJECT                 - mailto: or URL (RFC 8292)
 *
 * @see scripts/gen-vapid-keys.ts para generar keys
 */

import { createECDH } from 'node:crypto'
import webpush, { type PushSubscription as WebPushSub } from 'web-push'
import { prisma } from './prisma'
import { logger } from './logger'

let initialized = false
// Si la configuración es inválida no reintentamos en cada envío (la variable
// solo cambia con un nuevo despliegue) y evitamos llenar el log.
let initFailed = false

/**
 * Normaliza una clave VAPID sin cambiar su valor: quita espacios/saltos de
 * línea y comillas que se cuelan al pegarla en Vercel, pasa base64 estándar
 * (+ /) a base64url (- _) y quita el relleno "=". web-push exige base64url
 * sin "=", y en producción rechazaba la clave privada por ese formato.
 */
export function normalizeVapidKey(raw: string): string {
  let key = raw.trim()
  if (key.length >= 2 && (key[0] === '"' || key[0] === "'") && key[key.length - 1] === key[0]) {
    key = key.slice(1, -1).trim()
  }
  return key.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const BASE64URL = /^[A-Za-z0-9\-_]+$/

/** Diagnóstico de formato SIN el valor de la clave. */
function describeKeyFormat(raw: string, normalized: string): Record<string, unknown> {
  return {
    rawLength: raw.length,
    hadSurroundingWhitespace: raw !== raw.trim(),
    hadQuotes: /^\s*["']/.test(raw),
    hadPadding: /=\s*["']?\s*$/.test(raw),
    hadStandardBase64Chars: /[+/]/.test(raw),
    invalidCharsAfterCleanup: !BASE64URL.test(normalized),
    decodedBytes: BASE64URL.test(normalized) ? Buffer.from(normalized, 'base64url').length : null,
  }
}

function privateKeyMatchesPublic(privateKey: string, publicKey: string): boolean {
  try {
    const ecdh = createECDH('prime256v1')
    ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'))
    return ecdh.getPublicKey().equals(Buffer.from(publicKey, 'base64url'))
  } catch {
    return false
  }
}

function ensureInit(): boolean {
  if (initialized) return true
  if (initFailed) return false
  const rawPublic = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const rawPrivate = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT?.trim()
  if (!rawPublic || !rawPrivate || !subject) {
    logger.warn('[push] VAPID keys no configuradas. Push notifications deshabilitadas.')
    return false
  }

  const publicKey = normalizeVapidKey(rawPublic)
  const privateKey = normalizeVapidKey(rawPrivate)

  const privateBytes = BASE64URL.test(privateKey) ? Buffer.from(privateKey, 'base64url').length : 0
  if (privateBytes !== 32) {
    initFailed = true
    logger.error(
      { privateKey: describeKeyFormat(rawPrivate, privateKey) },
      '[push] VAPID_PRIVATE_KEY inválida: no son 32 bytes en base64url. Hay que revisar la variable.',
    )
    return false
  }

  if (!privateKeyMatchesPublic(privateKey, publicKey)) {
    initFailed = true
    logger.error(
      {
        privateKey: describeKeyFormat(rawPrivate, privateKey),
        publicKey: describeKeyFormat(rawPublic, publicKey),
      },
      '[push] VAPID_PRIVATE_KEY no corresponde a NEXT_PUBLIC_VAPID_PUBLIC_KEY. Push deshabilitado.',
    )
    return false
  }

  if (privateKey !== rawPrivate || publicKey !== rawPublic) {
    logger.warn(
      {
        privateKey: describeKeyFormat(rawPrivate, privateKey),
        publicKey: describeKeyFormat(rawPublic, publicKey),
      },
      '[push] Clave VAPID con formato corregido al iniciar (mismo valor).',
    )
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey)
    initialized = true
    return true
  } catch (e) {
    initFailed = true
    logger.error({ err: e instanceof Error ? e.message : 'Unknown' }, '[push] Error setVapidDetails')
    return false
  }
}

export interface PushPayload {
  title: string
  body: string
  url?: string
  tag?: string
  /**
   * Si es true, la notificación nativa no se autodescarta
   * (requireInteraction en el Service Worker). Reservado para casos
   * genuinamente urgentes (antifraude ALTA) — default false/undefined
   * para todo lo demás, evita fatiga de notificaciones.
   */
  persistent?: boolean
}

/**
 * Envia push notification a TODAS las suscripciones activas del sistema.
 *
 * Usado por el cron de alertas: cuando un Caso ALTA se crea, todos los
 * admins reciben un push (incluso si no tienen la pagina abierta).
 *
 * Las suscripciones que devuelven 410 Gone o 404 Not Found se eliminan
 * automaticamente (el browser las invalido).
 *
 * Retorna el numero de notificaciones enviadas exitosamente.
 * Si VAPID no esta configurado, retorna 0 sin error (permite que el
 * resto del sistema funcione sin push configurado en dev).
 */
export async function broadcastPush(payload: PushPayload): Promise<number> {
  if (!ensureInit()) return 0

  const subscriptions = await prisma.pushSubscription.findMany({
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  })

  if (subscriptions.length === 0) return 0

  const jsonPayload = JSON.stringify(payload)
  let successCount = 0
  const expired: string[] = []

  // Fan-out: procesa todas en paralelo (web-push es sync por request
  // pero cada send es independiente). Con cap de concurrencia para
  // no saturar el event loop si hay cientos de suscripciones.
  const CONCURRENCY = 10
  for (let i = 0; i < subscriptions.length; i += CONCURRENCY) {
    const batch = subscriptions.slice(i, i + CONCURRENCY)
    await Promise.all(
      batch.map(async (sub) => {
        const webpushSub: WebPushSub = {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        }
        try {
          await webpush.sendNotification(webpushSub, jsonPayload, { timeout: 5000 })
          successCount++
          // Update lastSeenAt para garbage collection
          await prisma.pushSubscription.update({
            where: { id: sub.id },
            data: { lastSeenAt: new Date() },
          }).catch(() => undefined) // no-op si falla
        } catch (e: unknown) {
          const statusCode = (e as { statusCode?: number }).statusCode
          if (statusCode === 404 || statusCode === 410) {
            // Suscripcion expirada: marcar para borrar
            expired.push(sub.id)
            logger.info({ endpoint: sub.endpoint.slice(0, 60) }, '[push] Suscripcion expirada (404/410)')
          } else {
            const errMsg = e instanceof Error ? e.message : 'Unknown'
            logger.warn({ err: errMsg, statusCode }, '[push] Error enviando notificacion')
          }
        }
      }),
    )
  }

  // Cleanup: borrar suscripciones expiradas en una sola query
  if (expired.length > 0) {
    try {
      await prisma.pushSubscription.deleteMany({
        where: { id: { in: expired } },
      })
      logger.info({ count: expired.length }, '[push] Suscripciones expiradas eliminadas')
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'Unknown'
      logger.warn({ err: errMsg }, '[push] Error eliminando suscripciones expiradas')
    }
  }

  return successCount
}

/**
 * Envia push a las suscripciones de UN usuario especifico.
 * Usado cuando queremos notificar solo al admin asignado al caso
 * (en vez de broadcast a todos).
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<number> {
  if (!ensureInit()) return 0

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  })

  if (subscriptions.length === 0) return 0

  const jsonPayload = JSON.stringify(payload)
  let successCount = 0
  const expired: string[] = []

  for (const sub of subscriptions) {
    const webpushSub: WebPushSub = {
      endpoint: sub.endpoint,
      keys: { p256dh: sub.p256dh, auth: sub.auth },
    }
    try {
      await webpush.sendNotification(webpushSub, jsonPayload)
      successCount++
      await prisma.pushSubscription.update({
        where: { id: sub.id },
        data: { lastSeenAt: new Date() },
      }).catch(() => undefined)
    } catch (e: unknown) {
      const statusCode = (e as { statusCode?: number }).statusCode
      if (statusCode === 404 || statusCode === 410) {
        expired.push(sub.id)
      } else {
        const errMsg = e instanceof Error ? e.message : 'Unknown'
        logger.warn({ err: errMsg, statusCode, userId }, '[push] Error enviando a usuario')
      }
    }
  }

  if (expired.length > 0) {
    await prisma.pushSubscription.deleteMany({
      where: { id: { in: expired } },
    }).catch(() => undefined)
  }

  return successCount
}

/**
 * Test helper: reset initialization state. Solo para tests.
 */
export function __resetPushInitForTests(): void {
  initialized = false
  initFailed = false
}
