import { prisma } from '@/lib/prisma'

/**
 * #1299: qué productos activos aplican a domicilio, para la pantalla del repartidor. Solo código y la marca;
 * ningún precio (BLOQUEAR_PRECIOS_REPARTIDOR, #1074). Se lee en el servidor de /repartidor: el repartidor no
 * tiene permiso sobre /api/productos/configs, que sí trae precios.
 */
export async function productosParaRepartidor(): Promise<Array<{ codigo: string; aplicaDomicilio: boolean }>> {
  const productos = await prisma.producto.findMany({
    where: { activo: true },
    select: { codigo: true, aplicaDomicilio: true },
    orderBy: { codigo: 'asc' },
  })
  return productos.map((p) => ({ codigo: p.codigo, aplicaDomicilio: p.aplicaDomicilio }))
}
