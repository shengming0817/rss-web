import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { antdStyles } from '../../build/antd-styles'
import { demoPlugin } from './demo/plugin'
export default defineConfig(({ mode, command }) => {
  if (mode === 'demo' && command !== 'serve') throw new Error('Demo is serve-only')
  return {
    plugins: [antdStyles(), react(), ...(mode === 'demo' ? [demoPlugin()] : [])],
    build: { sourcemap: false, target: 'esnext', outDir: process.env.RSS_DA_BUILD_DIR ?? 'dist' },
    server: { host: '127.0.0.1' },
  }
})
