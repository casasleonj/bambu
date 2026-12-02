import { prisma, clean } from './reset-clean'

// clean.ts es un script de mantenimiento/dev: vacía las tablas del catálogo de
// test. Se conserva como punto de entrada propio (lo invocan revisiones y el
// contrato de #737/#1092 comprueba que sale ≠ 0 al fallar), pero la lógica vive
// en reset-clean.ts para que reset-locked.ts la ejecute en su mismo proceso
// (#743: antes eran dos procesos `npx tsx` por reset).
//
// Usa DIRECT_URL (usuario con permisos de DDL) para poder hacer TRUNCATE CASCADE.
// Si no está definido, cae de forma segura a DATABASE_URL (puede fallar por
// permisos), igual que antes.
clean()
  .catch((err) => {
    // #737: salir ≠ 0 ante un error real. `catch(console.error)` registraba el
    // error y dejaba el proceso en 0, así que `clean.ts` mentía sobre haber
    // limpiado la base. Mismo patrón que prisma/seed.ts.
    console.error('Clean error:', err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
