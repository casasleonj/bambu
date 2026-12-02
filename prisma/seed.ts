/**
 * Seed: Agua Bambú v2.
 *
 * - 5 users (admin, asis, sell, repar, cont) — mustChangePassword = false
 * - 6 trabajadores (Kevin, Yesid, Jhonnatan, Romel, Edwin, Jose)
 *   * Edwin (EMPACADOR) and Jose (ENTUBADOR) have no User
 *   * Lilia (User asis) has no Trabajador
 *   * The other 4 Users link to their Trabajador via userId
 * - 12+ Config rows (empresa, alertas, foto, bloqueo)
 * - 5 Productos + PrecioVolumen + PrecioHistorial
 *
 * Idempotent: uses upsert where unique exists, findFirst+create otherwise.
 * Safe to run twice in dev.
 */
import { RolUsuario, TipoPagoTrabajador } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { exigirBaseLocal } from './seed-guard'
import { prisma } from './reset-clean'

// Los seeds crean usuarios con contraseñas conocidas: solo se ejecutan contra una base local (ver seed-guard.ts).
const SALT_ROUNDS = 12

const HASH_CACHE = new Map<string, string>()
async function hashPassword(plain: string): Promise<string> {
  const cached = HASH_CACHE.get(plain)
  if (cached) return cached
  const hashed = await bcrypt.hash(plain, SALT_ROUNDS)
  HASH_CACHE.set(plain, hashed)
  return hashed
}

interface UserSeed {
  username: string
  password: string
  rol: RolUsuario
  nombre: string
  apellido: string
  /** If set, the user will be linked to the Trabajador with this nombre (and rol) */
  linkToTrabajador?: { nombre: string; rol: string }
  /** #1057: titular inicial del permiso de modificar precios (solo datos de desarrollo). */
  puedeModificarPrecios?: boolean
}

interface TrabajadorSeed {
  nombre: string
  telefono: string
  rol: 'REPARTIDOR' | 'SELLADOR' | 'EMPACADOR' | 'ENTUBADOR' | 'ADMIN'
  usaMoto: boolean
  capacidadKg: number
  tipoPago: TipoPagoTrabajador
  /** If set, link Trabajador.userId to the user with this username */
  linkToUsername?: string
}

const USERS: UserSeed[] = [
  {
    username: 'admin',
    password: 'admin123',
    rol: RolUsuario.ADMIN,
    nombre: 'Jhonnatan',
    apellido: 'Quispe',
    linkToTrabajador: { nombre: 'Jhonnatan Quispe', rol: 'ADMIN' },
    puedeModificarPrecios: true,
  },
  {
    username: 'asistente',
    password: 'asist123',
    rol: RolUsuario.ASISTENTE,
    nombre: 'Lilia',
    apellido: 'Castilla',
    // No Trabajador link — Lilia is user-only
  },
  {
    username: 'sellador',
    password: 'sell123',
    rol: RolUsuario.SELLADOR,
    nombre: 'Kevin',
    apellido: 'Caballero',
    linkToTrabajador: { nombre: 'Kevin Caballero', rol: 'SELLADOR' },
  },
  {
    username: 'repartidor',
    password: 'rep123',
    rol: RolUsuario.REPARTIDOR,
    nombre: 'Yesid',
    apellido: 'Ramírez',
    linkToTrabajador: { nombre: 'Yesid Ramírez', rol: 'REPARTIDOR' },
  },
  {
    username: 'contador',
    password: 'cont123',
    rol: RolUsuario.CONTADOR,
    nombre: 'Romel',
    apellido: 'Torres',
    linkToTrabajador: { nombre: 'Romel Torres', rol: 'ADMIN' },
  },
]

const TRABAJADORES: TrabajadorSeed[] = [
  {
    nombre: 'Kevin Caballero',
    telefono: '3001110001',
    rol: 'SELLADOR',
    usaMoto: false,
    capacidadKg: 0,
    tipoPago: TipoPagoTrabajador.FIJO,
    linkToUsername: 'sellador',
  },
  {
    nombre: 'Yesid Ramírez',
    telefono: '3001110002',
    rol: 'REPARTIDOR',
    usaMoto: true,
    capacidadKg: 500,
    tipoPago: TipoPagoTrabajador.COMISION,
    linkToUsername: 'repartidor',
  },
  {
    nombre: 'Jhonnatan Quispe',
    telefono: '3001110003',
    rol: 'ADMIN',
    usaMoto: false,
    capacidadKg: 0,
    tipoPago: TipoPagoTrabajador.FIJO,
    linkToUsername: 'admin',
  },
  {
    nombre: 'Romel Torres',
    telefono: '3001110004',
    rol: 'ADMIN',
    usaMoto: false,
    capacidadKg: 0,
    tipoPago: TipoPagoTrabajador.FIJO,
    linkToUsername: 'contador',
  },
  // Edwin y Jose son SOLO Trabajadores (sin User)
  {
    nombre: 'Edwin Vargas',
    telefono: '3001110005',
    rol: 'EMPACADOR',
    usaMoto: false,
    capacidadKg: 0,
    tipoPago: TipoPagoTrabajador.FIJO,
  },
  {
    nombre: 'Jose Mendoza',
    telefono: '3001110006',
    rol: 'ENTUBADOR',
    usaMoto: false,
    capacidadKg: 0,
    tipoPago: TipoPagoTrabajador.FIJO,
  },
]

const CONFIGS: Array<{ clave: string; valor: string; descripcion?: string }> = [
  // Operación
  { clave: 'BASE_DIA', valor: '50000', descripcion: 'Base diaria para cálculo de comisiones mixtas' },
  { clave: 'DIAS_ALERTA_NO_VERIFICADO', valor: '15', descripcion: 'Días para alertar clientes no verificados' },
  { clave: 'DIAS_VENCIMIENTO_PROMESA', valor: '2', descripcion: 'Días antes de marcar promesa de pago vencida' },
  { clave: 'MAX_PEDIDOS_DIA_ALERTA', valor: '2', descripcion: 'Máx pedidos/día antes de alerta' },
  { clave: 'LIMITE_PEDIDOS_FIADOS_DEFAULT', valor: '2', descripcion: 'Límite default de pedidos fiados por cliente (debe matchear LIMITE_FIADOS_DEFAULT en src/lib/constants.ts)' },
  { clave: 'MAX_UNIDADES_EMBARQUE', valor: '70', descripcion: 'Máximo de unidades por embarque (debe matchear MAX_UNIDADES en embarque-validation.service.ts)' },

  // Umbrales de alertas antifraude (Bloque: Sistema de Alertas)
  { clave: 'MULTIPLICADOR_MONTO_ANOMALO', valor: '2', descripcion: 'Multiplicador sobre mediana para disparar alerta MONTO_ANOMALO' },
  { clave: 'VARIACION_PRECIO_BRUSCO_PCT', valor: '30', descripcion: '% máximo de variación de precio vs último pedido sin alerta (1-100)' },
  { clave: 'UMBRAL_DEUDA_REPARTIDOR_PACAS', valor: '50', descripcion: 'Umbral de deuda acumulada (pacas) para alerta REPARTIDOR_DEUDA_ALTA' },
  { clave: 'DIAS_SIN_JUSTIFICAR_DESCUENTO', valor: '2', descripcion: 'Días sin justificar para alerta DESCUENTO_NO_JUSTIFICADO' },
  { clave: 'PCT_DEVOLUCIONES_ANORMALES', valor: '2', descripcion: 'Multiplicador sobre promedio de devoluciones/roturas para alerta (>=1)' },

  // Reglas de negocio activables
  { clave: 'BLOQUEAR_PRECIOS_REPARTIDOR', valor: 'true', descripcion: 'Si true, REPARTIDOR no ve ni modifica precios' },
  { clave: 'GESTION_ADMIN_SIN_EMBARQUE', valor: 'false', descripcion: 'TEMPORAL (#472): si true, el ADMIN registra entregas y cobros de pedidos sin pasar por un embarque' },
  { clave: 'REQUIERE_FOTO_ENTREGA', valor: 'true', descripcion: 'Si true, REPARTIDOR y trabajadores con moto deben tomar foto' },
  { clave: 'METODOS_REQUIEREN_CONFIRMACION', valor: 'NEQUI,TRANSFERENCIA,DAVIPLATA', descripcion: 'ADR-PAGO-REPORTADO-CONFIRMADO-001: CSV de métodos cuyo Pago nace REPORTADO (hay que verificar que el dinero entró). EFECTIVO/BONO nacen CONFIRMADO.' },
  // USUARIO_CONFIRMA_PAGOS lo setea el ADMIN manualmente (userId del que revisa el banco).

  // GPS repartidor (Fase 2)
  { clave: 'umbralGpsEntregaMetros', valor: '30', descripcion: 'Distancia máxima en metros entre GPS del repartidor y la ubicación del cliente para considerar entrega válida' },
  { clave: 'requerirGpsParaEntrega', valor: 'true', descripcion: 'Si true, se exige GPS en la entrega' },
  { clave: 'permitirEntregaSinGpsConJustificacion', valor: 'true', descripcion: 'Si true, permite entrega sin GPS si se envía justificación' },

  // Empresa
  { clave: 'empresa_nombre', valor: 'Agua Bambú' },
  { clave: 'empresa_nit', valor: '49008664', descripcion: 'Cédula/NIT del propietario' },
  { clave: 'empresa_direccion', valor: 'Vereda Centro, Pueblo Nuevo' },
  { clave: 'empresa_telefono', valor: '300 000 0000' },
  { clave: 'empresa_email', valor: 'contacto@aguabambu.com' },
]

const PRECIO_BASE: Record<string, number> = {
  PACA_AGUA: 6500,
  PACA_HIELO: 8000,
  BOTELLON: 7500,
  BOLSA_AGUA: 2500,
  BOLSA_HIELO: 3000,
}

const PRODUCTOS = [
  {
    codigo: 'PACA_AGUA',
    nombre: 'Paca de Agua (40u 300ml)',
    unidad: 'paca',
    contenido: '40 bolsas x 300ml',
    aplicaDomicilio: true,
    sobreCostoDomicilio: 0,
  },
  {
    codigo: 'PACA_HIELO',
    nombre: 'Paca de Hielo (20u 600ml)',
    unidad: 'paca',
    contenido: '20 bolsas x 600ml',
    aplicaDomicilio: true,
    sobreCostoDomicilio: 0,
  },
  {
    codigo: 'BOTELLON',
    nombre: 'Botellón 20LT',
    unidad: 'unidad',
    contenido: '20 litros',
    aplicaDomicilio: true,
    sobreCostoDomicilio: 2500,
  },
  {
    codigo: 'BOLSA_AGUA',
    nombre: 'Bolsa de Agua 300ml',
    unidad: 'unidad',
    contenido: '300ml',
    aplicaDomicilio: true,
    sobreCostoDomicilio: 0,
  },
  {
    codigo: 'BOLSA_HIELO',
    nombre: 'Bolsa de Hielo 600ml',
    unidad: 'unidad',
    contenido: '600ml',
    aplicaDomicilio: true,
    sobreCostoDomicilio: 0,
  },
] as const

const PRECIOS_VOLUMEN: Array<{ codigo: string; cantMin: number; cantMax: number | null; precio: number }> = [
  { codigo: 'PACA_AGUA', cantMin: 1, cantMax: 4, precio: 2800 },
  { codigo: 'PACA_AGUA', cantMin: 5, cantMax: 9, precio: 2500 },
  { codigo: 'PACA_AGUA', cantMin: 10, cantMax: null, precio: 2300 },
  { codigo: 'PACA_HIELO', cantMin: 1, cantMax: null, precio: 2500 },
  { codigo: 'BOTELLON', cantMin: 1, cantMax: null, precio: 7500 },
  { codigo: 'BOLSA_AGUA', cantMin: 1, cantMax: null, precio: 300 },
  { codigo: 'BOLSA_HIELO', cantMin: 1, cantMax: null, precio: 500 },
]

async function seedUsers() {
  for (const u of USERS) {
    const hashed = await hashPassword(u.password)
    await prisma.user.upsert({
      where: { username: u.username },
      update: {
        password: hashed,
        rol: u.rol,
        nombre: u.nombre,
        apellido: u.apellido,
        mustChangePassword: false,
        activo: true,
        ...(u.puedeModificarPrecios !== undefined ? { puedeModificarPrecios: u.puedeModificarPrecios } : {}),
      },
      create: {
        username: u.username,
        password: hashed,
        rol: u.rol,
        nombre: u.nombre,
        apellido: u.apellido,
        mustChangePassword: false,
        activo: true,
        puedeModificarPrecios: u.puedeModificarPrecios ?? false,
      },
    })
  }
  console.log(`✅ ${USERS.length} users seeded`)
}

async function seedTrabajadores() {
  for (const t of TRABAJADORES) {
    const existing = await prisma.trabajador.findFirst({
      where: { telefono: t.telefono },
    })
    if (existing) {
      await prisma.trabajador.update({
        where: { id: existing.id },
        data: {
          nombre: t.nombre,
          rol: t.rol,
          usaMoto: t.usaMoto,
          capacidadKg: t.capacidadKg,
          tipoPago: t.tipoPago,
          activo: true,
        },
      })
    } else {
      await prisma.trabajador.create({
        data: {
          nombre: t.nombre,
          telefono: t.telefono,
          rol: t.rol,
          usaMoto: t.usaMoto,
          capacidadKg: t.capacidadKg,
          tipoPago: t.tipoPago,
          activo: true,
        },
      })
    }
  }
  console.log(`✅ ${TRABAJADORES.length} trabajadores seeded`)
}

/**
 * Link User↔Trabajador by userId.
 * Run AFTER both users and trabajadores exist.
 * Unlinks first to avoid stale references.
 */
async function linkUsersToTrabajadores() {
  for (const t of TRABAJADORES) {
    if (!t.linkToUsername) continue
    const user = await prisma.user.findUnique({ where: { username: t.linkToUsername } })
    const trab = await prisma.trabajador.findFirst({ where: { telefono: t.telefono } })
    if (!user || !trab) {
      console.warn(`  ⚠️  Could not link ${t.linkToUsername} ↔ ${t.nombre} (user or trabajador missing)`)
      continue
    }
    // First unlink anyone pointing to this userId
    await prisma.trabajador.updateMany({
      where: { userId: user.id },
      data: { userId: null },
    })
    // Also unlink anyone pointing to this trabajador's id
    await prisma.trabajador.updateMany({
      where: { id: trab.id, NOT: { userId: null } },
      data: { userId: null },
    })
    // Now link
    await prisma.trabajador.update({
      where: { id: trab.id },
      data: { userId: user.id },
    })
  }
  const linked = await prisma.trabajador.count({ where: { userId: { not: null } } })
  console.log(`✅ ${linked} user↔trabajador links created`)
}

async function seedConfigs() {
  for (const cfg of CONFIGS) {
    await prisma.config.upsert({
      where: { clave: cfg.clave },
      update: { valor: cfg.valor },
      create: { clave: cfg.clave, valor: cfg.valor },
    })
  }
  console.log(`✅ ${CONFIGS.length} configs seeded`)
}

/**
 * Reglas de notificación por defecto: preservan el alcance efectivo que
 * ya tenían broadcastPush() antes del sistema de ruteo configurable —
 * ADMIN/ASISTENTE/CONTADOR son los únicos roles a los que se les ofrece
 * el opt-in de push, así que son el mismo público que ya recibía estos
 * 3 avisos. Los tipos de evento nuevos NO se siembran acá a propósito —
 * arrancan sin regla (nadie recibe nada) hasta que un ADMIN los
 * configure explícitamente en /admin/notificaciones.
 */
const DEFAULT_NOTIFICATION_RULES: Array<{
  eventType: 'CLIENTE_CREADO' | 'PEDIDO_CREADO' | 'EMBARQUE_CERRADO'
  roles: Array<'ADMIN' | 'ASISTENTE' | 'CONTADOR'>
}> = [
  { eventType: 'CLIENTE_CREADO', roles: ['ADMIN', 'ASISTENTE', 'CONTADOR'] },
  { eventType: 'PEDIDO_CREADO', roles: ['ADMIN', 'ASISTENTE', 'CONTADOR'] },
  { eventType: 'EMBARQUE_CERRADO', roles: ['ADMIN', 'ASISTENTE', 'CONTADOR'] },
]

async function seedNotificationRules() {
  for (const rule of DEFAULT_NOTIFICATION_RULES) {
    await prisma.notificationRule.upsert({
      where: { eventType: rule.eventType },
      create: { eventType: rule.eventType, enabled: true, roles: rule.roles },
      update: {},
    })
  }
  console.log(`✅ ${DEFAULT_NOTIFICATION_RULES.length} notification rules seeded (idempotent)`)
}

/**
 * SYSTEM user: usuario técnico usado por crons y procesos automatizados
 * como creador de Casos y demás registros que requieren un `creadoPorId`.
 *
 * - No tiene credenciales de login (password es un hash de un string
 *   claramente no usable).
 * - Rol: ADMIN para tener permisos totales a nivel de queries internas.
 * - Inactivo: false (existe y puede ser FK), pero nadie puede hacer login
 *   porque la pantalla de login rechaza usuarios sin password conocido.
 * - Idempotente: usa upsert por username.
 */
async function seedSystemUser() {
  const SYSTEM_PASSWORD = 'SYSTEM_NEVER_LOGIN_' + Date.now()
  const hashed = await hashPassword(SYSTEM_PASSWORD)

  const existing = await prisma.user.findUnique({ where: { username: 'system@bambu.local' } })
  if (existing) {
    // No actualizar password en re-runs (mantener el hash original).
    await prisma.user.update({
      where: { id: existing.id },
      data: {
        nombre: 'Sistema',
        apellido: '',
        rol: RolUsuario.ADMIN,
        activo: true,
      },
    })
  } else {
    await prisma.user.create({
      data: {
        username: 'system@bambu.local',
        password: hashed,
        rol: RolUsuario.ADMIN,
        nombre: 'Sistema',
        apellido: '',
        activo: true,
        mustChangePassword: false,
      },
    })
  }
  console.log(`✅ SYSTEM user seeded (idempotent)`)
}

/**
 * Cliente canónico para ventas anónimas (VENTA_RAPIDA / VENTA_LIBRE).
 * - El id literal 'CONSUMIDOR_FINAL' es un contrato fuerte en 13+ lugares.
 * - activo=false lo oculta de la lista de clientes para todos los roles.
 * - creadoPorRol=ASISTENTE es el default del schema (no hay valor SYSTEM).
 */
async function seedConsumidorFinal() {
  const existing = await prisma.cliente.findUnique({ where: { id: 'CONSUMIDOR_FINAL' } })
  if (existing) {
    if (existing.activo) {
      await prisma.cliente.update({
        where: { id: 'CONSUMIDOR_FINAL' },
        data: { activo: false, nombre: 'Consumidor Final', telefono: '' },
      })
      console.log('✅ CONSUMIDOR_FINAL cliente: activo corregido a false')
    } else {
      console.log('✅ CONSUMIDOR_FINAL cliente already seeded (idempotent)')
    }
    return
  }
  await prisma.cliente.create({
    data: {
      id: 'CONSUMIDOR_FINAL',
      nombre: 'Consumidor Final',
      telefono: '',
      direccion: '',
      activo: false,
      creadoPorRol: RolUsuario.ASISTENTE,
      verificado: false,
      bloqueado: false,
    },
  })
  console.log('✅ CONSUMIDOR_FINAL cliente seeded (id=CONSUMIDOR_FINAL, activo=false)')
}

async function seedProductos() {
  for (const p of PRODUCTOS) {
    const precioBase = PRECIO_BASE[p.codigo] ?? 0
    await prisma.producto.upsert({
      where: { codigo: p.codigo },
      update: {
        nombre: p.nombre,
        unidad: p.unidad,
        contenido: p.contenido,
        aplicaDomicilio: p.aplicaDomicilio,
        sobreCostoDomicilio: p.sobreCostoDomicilio,
        precioBase,
        activo: true,
      },
      create: {
        codigo: p.codigo,
        nombre: p.nombre,
        unidad: p.unidad,
        contenido: p.contenido,
        aplicaDomicilio: p.aplicaDomicilio,
        sobreCostoDomicilio: p.sobreCostoDomicilio,
        precioBase,
        activo: true,
      },
    })
  }
  console.log(`✅ ${PRODUCTOS.length} productos seeded`)
}

async function seedPreciosVolumen() {
  for (const pv of PRECIOS_VOLUMEN) {
    const producto = await prisma.producto.findUnique({ where: { codigo: pv.codigo } })
    if (!producto) continue
    await prisma.precioVolumen.upsert({
      where: { productoId_canal_cantMin: { productoId: producto.id, canal: 'AMBOS', cantMin: pv.cantMin } },
      update: { precio: pv.precio, cantMax: pv.cantMax },
      create: {
        productoId: producto.id,
        cantMin: pv.cantMin,
        cantMax: pv.cantMax,
        precio: pv.precio,
      },
    })
  }
  console.log(`✅ ${PRECIOS_VOLUMEN.length} precios por volumen seeded`)
}

async function seedPrecioHistorial() {
  const existing = await prisma.precioHistorial.count()
  if (existing > 0) {
    console.log(`⏭️  PrecioHistorial already has ${existing} rows, skipping`)
    return
  }
  await prisma.precioHistorial.createMany({
    data: PRODUCTOS.map(p => ({
      producto: p.codigo,
      precio: PRECIO_BASE[p.codigo] ?? 0,
      creadoPor: 'admin',
    })),
  })
  console.log(`✅ ${PRODUCTOS.length} precio historial entries seeded`)
}

// #743: se exporta para que reset-locked.ts lo ejecute en su propio proceso en
// vez de lanzar `npx tsx prisma/seed.ts` como hijo (mismo cambio que en
// seed-test.ts). El guard va DENTRO de la función: si corriera al importar,
// cualquier módulo que importe este archivo abortaría al cargarse.
export async function seedFull(): Promise<void> {
  exigirBaseLocal()
  console.log('🌱 Seeding database...')

  // Order matters: users + trabajadores in parallel-safe batches, then link.
  await seedUsers()
  await seedSystemUser()
  await seedTrabajadores()
  await linkUsersToTrabajadores()
  await seedConfigs()
  await seedNotificationRules()
  await seedConsumidorFinal()
  await seedProductos()
  await seedPreciosVolumen()
  await seedPrecioHistorial()

  // Summary
  const counts = {
    users: await prisma.user.count(),
    trabajadores: await prisma.trabajador.count(),
    trabajadoresConUser: await prisma.trabajador.count({ where: { userId: { not: null } } }),
    configs: await prisma.config.count(),
    clientes: await prisma.cliente.count(),
    productos: await prisma.producto.count(),
    preciosVolumen: await prisma.precioVolumen.count(),
  }
  console.log('📊 Summary:', counts)
  console.log('🎉 Seed complete!')
  console.log('   Login: admin/admin123, asistente/asist123, sellador/sell123, repartidor/rep123, contador/cont123')
}

// Ejecutable directo (`npx tsx prisma/seed.ts`). Dentro de reset-locked.ts se
// importa seedFull().
if (process.argv[1] && /seed\.ts$/.test(process.argv[1])) {
  seedFull()
    .catch((e) => {
      console.error('Seed error:', e)
      process.exit(1)
    })
    .finally(async () => {
      await prisma.$disconnect()
    })
}
