import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // Läuft unter jeder Adresse, auch in einem Unterordner.
  base: './',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon-180.png'],
      workbox: { globPatterns: ['**/*.{js,css,html,woff2,png}'] },
      manifest: {
        name: 'HoneySplit',
        short_name: 'HoneySplit',
        description: 'Gemeinsame Kosten führen und aufteilen',
        lang: 'de',
        display: 'standalone',
        start_url: './',
        scope: './',
        background_color: '#f4f3f8',
        theme_color: '#2c2040',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
