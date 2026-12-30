// Opt-in, dedicated disposable C1/C2a PostgreSQL only; never normal CI.
import { defineConfig } from 'vitest/config'
import path from 'node:path'
export default defineConfig({
  test:{environment:'node',include:['src/lib/__tests__/lab/fiado-c2a-concurrencia-865.lab.ts'],testTimeout:60000},
  resolve:{alias:{'@':path.resolve(__dirname,'src')}},
})
