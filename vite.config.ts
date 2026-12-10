import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, Plugin} from 'vite';

const disableHmrReloadPlugin: Plugin = {
  name: 'disable-hmr-reload',
  enforce: 'post',
  transform(code, id) {
    if (id.includes('@vite/client') || id.includes('vite/dist/client')) {
      return code
        .replace(/location\.reload\(\)/g, '/* reload-disabled-in-aistudio */')
        .replace(/pageReload\(\)/g, '/* pageReload-disabled-in-aistudio */');
    }
    return code;
  },
};

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), disableHmrReloadPlugin],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('react-dom') || id.includes('react/') || id.includes('scheduler')) {
                return 'vendor-react';
              }
              if (id.includes('motion') || id.includes('framer-motion')) {
                return 'vendor-motion';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              return 'vendor-misc';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      hmr: false,
      watch: null,
      allowedHosts: true as const,
    },
  };
});
