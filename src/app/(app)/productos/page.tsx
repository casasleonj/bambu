import { prisma } from '@/lib/prisma'
import ProductosClient from './productos-client'
import { auth } from '@/lib/auth'

export default async function ProductosPage() {
  const session = await auth()
  const userRole = (session?.user as { role?: string } | undefined)?.role
  const isAdmin = userRole === 'ADMIN'

  const productos = await prisma.producto.findMany({
    where: { activo: true },
    include: {
      precios: {
        where: { activo: true },
        orderBy: [{ cantMin: 'asc' }, { canal: 'asc' }],
      },
    },
    orderBy: { codigo: 'asc' },
  })

  // #1060 F2: los rangos desactivados se muestran aparte («Inactivos») para poder reactivarlos.
  const inactivos = await prisma.precioVolumen.findMany({
    where: { activo: false, productoId: { in: productos.map((p) => p.id) } },
    orderBy: [{ cantMin: 'asc' }, { canal: 'asc' }],
  })
  const data = JSON.parse(JSON.stringify(productos.map((p) => ({
    ...p,
    preciosInactivos: inactivos.filter((i) => i.productoId === p.id),
  }))))

  return <ProductosClient productos={data} isAdmin={isAdmin} />
}
