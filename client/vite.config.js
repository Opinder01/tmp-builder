import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',      // ask user before updating SW — prevents disrupting active edit sessions
      injectRegister: 'auto',
      includeAssets: ['logo.png', 'favicon.ico', 'favicon.svg', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png'],

      manifest: {
        id:               '/',
        name:             'TMP Builder',
        short_name:       'TMP Builder',
        description:      'Professional Traffic Management Plan software built for BC traffic control companies.',
        start_url:        '/dashboard',
        scope:            '/',
        display:          'standalone',
        orientation:      'landscape-primary',
        theme_color:      '#0d1f3c',
        background_color: '#f8fafc',
        lang:             'en-CA',
        categories:       ['business', 'productivity', 'utilities'],
        icons: [
          { src: '/pwa-192.png',          sizes: '192x192',  type: 'image/png' },
          { src: '/pwa-512.png',          sizes: '512x512',  type: 'image/png' },
          { src: '/pwa-maskable-512.png', sizes: '512x512',  type: 'image/png', purpose: 'maskable' },
        ],
        screenshots: [
          {
            src:   '/favicon-preview-128.png',
            sizes: '128x128',
            type:  'image/png',
            form_factor: 'wide',
            label: 'TMP Builder dashboard',
          },
        ],
      },

      workbox: {
        // Cache static app shell only — never cache Maps tiles, API responses, or auth
        globPatterns: ['**/*.{js,css,html,woff2,woff,ttf,svg,ico}'],
        globIgnores:  ['**/signs/**'],  // sign assets are many; let them load on demand

        runtimeCaching: [
          // App icons + logo — cache-first
          {
            urlPattern: /\/(logo|pwa-|favicon).*\.(png|svg|ico)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'tmp-brand-assets',
              expiration: { maxAgeSeconds: 60 * 60 * 24 * 90 },
            },
          },
          // BC traffic signs — stale-while-revalidate
          {
            urlPattern: /\/signs\/.+\.(svg|png)$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'tmp-signs',
              expiration: { maxEntries: 500, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          // Google Maps JS API — network-first, short cache
          {
            urlPattern: /^https:\/\/maps\.googleapis\.com\//,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'tmp-gmaps-api',
              networkTimeoutSeconds: 5,
              expiration: { maxAgeSeconds: 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],

        // Never cache: auth API, Stripe, Supabase, map tiles, subscription status
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],

  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})
