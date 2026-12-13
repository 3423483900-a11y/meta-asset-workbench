import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function externalExtensionModulesPlugin(): Plugin {
  return {
    name: 'external-extension-modules',
    enforce: 'pre',
    resolveId(source) {
      if (source.startsWith('@ext/')) {
        return {
          id: `../${source.slice('@ext/'.length)}`,
          external: true,
        };
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [externalExtensionModulesPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    outDir: '../extension/ui-dist',
    emptyOutDir: true,
    minify: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'src/main.tsx'),
      output: {
        codeSplitting: false,
        entryFileNames: 'workbench.js',
        assetFileNames: (assetInfo) => {
          const isCss =
            assetInfo.name?.endsWith('.css') ||
            assetInfo.names?.some((n) => n.endsWith('.css'));
          return isCss ? 'workbench.css' : 'assets/[name][extname]';
        },
      },
    },
  },
});
