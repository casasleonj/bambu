import { defineConfig } from 'vitest/config'
import path from 'node:path'
// Únicamente una copia sintética desechable, nunca en CI.
export default defineConfig({test:{environment:'node',include:['src/lib/__tests__/lab/fiado-c2b-concurrencia-865.lab.ts'],testTimeout:60000},resolve:{alias:{'@':path.resolve(__dirname,'src')}}})
