import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Lo mismo que el rewrite /sb de vercel.json, para probar con `vite preview`:
// las pantallas de vendedores piden la base a través del propio sitio.
const proxySupabase = {
  '/sb': {
    target: 'https://lhqawwjszwjzxxsonvwa.supabase.co',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/sb/, ''),
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: proxySupabase,
  },
  preview: {
    proxy: proxySupabase,
  },
})
