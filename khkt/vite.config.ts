import { defineConfig } from 'vite';

/**
 * Vite configuration for Anh Sơn SafeMap.
 * Works on both Netlify and Vercel static/SPA deployments:
 * - Output directory: dist/
 * - Build command: npm run build
 */
export default defineConfig({
  define: {
    // Shown in the footer so testers can tell which build is deployed.
    __BUILD_DATE__: JSON.stringify(new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })),
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // Firebase and Leaflet change rarely: separate chunks cache better between deploys.
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/app-check'],
          leaflet: ['leaflet'],
        },
      },
    },
  },
  server: {
    port: 5173,
    open: false,
  },
});
