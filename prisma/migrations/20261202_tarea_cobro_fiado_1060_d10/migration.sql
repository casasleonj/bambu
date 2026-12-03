-- CreateTable
CREATE TABLE "TareaCobroFiado" (
    "id" TEXT NOT NULL,
    "pedidoId" TEXT NOT NULL,
    "vencimientoRef" TIMESTAMPTZ NOT NULL,
    "duenoTrabajadorId" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'ABIERTA',
    "creadaAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "avisadaAt" TIMESTAMPTZ,
    "escaladaAt" TIMESTAMPTZ,
    "cerradaAt" TIMESTAMPTZ,

    CONSTRAINT "TareaCobroFiado_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TareaCobroFiado_pedidoId_key" ON "TareaCobroFiado"("pedidoId");

-- CreateIndex
CREATE INDEX "TareaCobroFiado_estado_idx" ON "TareaCobroFiado"("estado");

-- CreateIndex
CREATE INDEX "TareaCobroFiado_duenoTrabajadorId_idx" ON "TareaCobroFiado"("duenoTrabajadorId");

-- AddForeignKey
ALTER TABLE "TareaCobroFiado" ADD CONSTRAINT "TareaCobroFiado_pedidoId_fkey" FOREIGN KEY ("pedidoId") REFERENCES "Pedido"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TareaCobroFiado" ADD CONSTRAINT "TareaCobroFiado_duenoTrabajadorId_fkey" FOREIGN KEY ("duenoTrabajadorId") REFERENCES "Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

