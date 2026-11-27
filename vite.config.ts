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
    ],
  },
  optimizeDeps: {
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
      'date-fns',
      'date-fns/locale',
      'sonner',
      '@supabase/supabase-js',
      'recharts',
      'motion',
      'motion/react',
      'clsx',
      'tailwind-merge',
      'uuid',
      'file-saver',
      'html2canvas-pro',
      'jspdf',
      '@capacitor/core',
      '@capacitor/app',
      '@capacitor/filesystem',
      '@capacitor/local-notifications',
      '@capacitor/share',
      '@capacitor-community/file-opener',
      '@capgo/capacitor-audio-recorder',
      'capacitor-native-settings'
    ],
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1600,
  },
  server: {
    hmr: false,
    ws: false,
  },
}));
