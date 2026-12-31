import { defineConfig } from 'vitest/config'
import path from 'node:path'
// Copia PostgreSQL desechable exclusivamente, no CI.
export default defineConfig({test:{environment:'node',include:['src/lib/__tests__/lab/fiado-reversion-concurrencia-865.lab.ts'],testTimeout:60000},resolve:{alias:{'@':path.resolve(__dirname,'src')}}})
