import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const host = process.env.TAURI_DEV_HOST;

// https://vitejs.dev/config/
export default defineConfig(() => ({
  // Vite plugins
  plugins: [tailwindcss()],

  // Path resolution
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
      '@/components': resolve(import.meta.dirname, 'src/components'),
      '@/types': resolve(import.meta.dirname, 'src/types'),
      '@/styles': resolve(import.meta.dirname, 'src/styles'),
      '@/services': resolve(import.meta.dirname, 'src/services'),
      '@/factories': resolve(import.meta.dirname, 'src/factories'),
      '@/utils': resolve(import.meta.dirname, 'src/utils'),
      '@/i18n': resolve(import.meta.dirname, 'src/i18n'),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : true,
    watch: {
      // 3. tell vite to ignore watching
      ignored: ['**/src-tauri/**', '**/.yoyo/**', '**/design/**', '**/docs/**'],
    },
  },

  // Build configuration
  build: {
    target: 'es2020',
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'tauri', test: /node_modules\/@tauri-apps\/api\// }],
        },
      },
    },
    // Optimize for production
    chunkSizeWarningLimit: 1000,
    assetsInlineLimit: 4096,
  },

  // Define global constants
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
  },

  // CSS configuration
  dev: {
    sourcemap: { css: true },
  },
}));
