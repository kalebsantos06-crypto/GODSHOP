import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

function disableHmrWebSocketPlugin(): Plugin {
  let hmrDisabled = true;
  return {
    name: 'godshop:disable-hmr-websocket',
    apply: 'serve',
    enforce: 'post',
    configResolved(config) {
      hmrDisabled = config.server.hmr === false || config.server.ws === false;
    },
    transform(code, id) {
      if (!hmrDisabled) return null;
      const normalizedId = id.replace(/\\/g, '/');
      if (!normalizedId.endsWith('/vite/dist/client/client.mjs')) return null;

      let patched = code.replace(
        'console.debug("[vite] connecting...");',
        'console.debug("[vite] HMR disabled.");'
      );
      patched = patched.replace(
        /const transport = normalizeModuleRunnerTransport\([\s\S]*?\n\);\n/,
        `const transport = normalizeModuleRunnerTransport({\n  async connect() {},\n  async disconnect() {},\n  async send() {}\n});\n`
      );
      patched = patched.replace(
        'transport.connect(createHMRHandler(handleMessage));',
        '/* HMR disabled: WebSocket skipped */'
      );

      return patched !== code ? { code: patched, map: null } : null;
    },
  };
}

export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
  plugins: [react(), tailwindcss(), disableHmrWebSocketPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-router-dom',
      '@tanstack/react-query',
      'recharts',
    ],
  },
  optimizeDeps: {
    entries: ['index.html'],
    holdUntilCrawlEnd: true,
    include: [
      'react',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-dom',
      'react-dom/client',
      'react-router-dom',
      '@tanstack/react-query',
      'lucide-react',
      'sonner',
      'clsx',
      'tailwind-merge',
      'date-fns',
      'date-fns/locale',
      'motion/react',
      'recharts',
      'file-saver',
      'jspdf',
      'html2canvas-pro',
      '@capacitor/core',
      '@capacitor/app',
      '@capacitor/filesystem',
      '@capacitor/local-notifications',
      '@capacitor/share',
      'capacitor-native-settings',
      '@capgo/capacitor-audio-recorder',
    ],
  },
  build: {
    outDir: 'dist',
    target: ['es2020', 'chrome87', 'safari14'],
    minify: 'esbuild',
    cssCodeSplit: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/react-router-dom/') || id.includes('/scheduler/')) {
            return 'vendor-react';
          }
          if (id.includes('/@tanstack/')) {
            return 'vendor-query';
          }
          if (id.includes('/@supabase/')) {
            return 'vendor-supabase';
          }
          if (id.includes('/recharts/') || id.includes('/d3-') || id.includes('/victory-vendor/')) {
            return 'vendor-charts';
          }
          if (id.includes('/jspdf/') || id.includes('/html2canvas')) {
            return 'vendor-pdf';
          }
          if (id.includes('/motion/') || id.includes('/framer-motion/')) {
            return 'vendor-motion';
          }
          if (id.includes('/@capacitor')) {
            return 'vendor-capacitor';
          }
          if (id.includes('/lucide-react/')) {
            return 'vendor-icons';
          }
          if (id.includes('/date-fns/')) {
            return 'vendor-dates';
          }
        },
      },
    },
  },
  server: {
    hmr: false,
    ws: false,
    watch: {
      ignored: [
        '**/data/**',
        '**/android/**',
        '**/dist/**',
        '**/dist-electron/**',
        '**/dist-electron-build/**',
        '**/backup_*/**',
        '**/.playwright-cli/**',
        '**/functions/**',
      ],
    },
  },
}));
