import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/fondo-app/',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Nombres estables para que el service worker pueda precachear la shell.
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
