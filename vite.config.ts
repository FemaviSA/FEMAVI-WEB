import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import legacy from '@vitejs/plugin-legacy'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // Soporte para celulares con Chrome/Android viejos (a un vendedor con un
    // Motorola viejo la web le quedaba en blanco): genera un bundle aparte
    // transpilado + polyfills que solo cargan los navegadores que lo necesitan.
    legacy({
      targets: ['defaults', 'chrome >= 64', 'android >= 64', 'safari >= 12', 'not dead'],
      modernPolyfills: true,
    }),
  ],
  server: {
    port: 5173,
  },
})
