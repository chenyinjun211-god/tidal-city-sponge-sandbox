import { defineConfig } from 'vite';

// 纯本地 Demo：使用相对 base，构建产物可直接用任意静态服务器打开
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: false
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1200
  }
});
