import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(rootDir, '..');

// 开发时把 /api 代理到本地后端；构建产物输出到 web/dist，由后端单进程直接托管。
export default defineConfig({
  plugins: [react()],
  base: '/',
  resolve: {
    alias: {
      '@shared': path.resolve(projectDir, 'shared'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: {
      // 允许读取 web 上一级目录里的 shared/dsl.mjs
      allow: [projectDir],
    },
    proxy: {
      '/api': {
        target: process.env.ARCH_CANVAS_API || 'http://127.0.0.1:4173',
        changeOrigin: true,
        // SSE 需要直通、不缓冲
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('Accept-Encoding', 'identity');
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
