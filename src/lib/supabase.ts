import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn(
    '[supabase] Faltan VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY. Copiá .env.example a .env.local y completá los valores.'
  );
}

/**
 * En las pantallas de vendedores la base se pide a través de nuestro propio
 * dominio (femavi.com.ar/sb/..., ver el rewrite en vercel.json) en vez de ir
 * directo a supabase.co.
 *
 * Por qué: el 10/12/2026 el celular de un vendedor (Moto g15, Chrome) abría la
 * página pero no podía hablar con supabase.co desde ella — "No pudimos validar
 * el PIN" y el pedido nunca llegaba al servidor —, aunque abriendo la dirección
 * de Supabase a mano sí cargaba. Pidiendo todo al mismo sitio no hay otro
 * dominio que el teléfono pueda frenar.
 *
 * Solo en /vendedores: el panel de administración usa actualizaciones en vivo
 * (websockets), que el rewrite de Vercel no pasa.
 */
const usarProxy =
  import.meta.env.PROD &&
  typeof window !== 'undefined' &&
  window.location.pathname.startsWith('/vendedores');

/** Dirección base de la base de datos para esta página (con o sin el desvío). */
export const SUPABASE_BASE_URL = usarProxy ? `${window.location.origin}/sb` : supabaseUrl;

// La sesión del admin se guarda con un nombre que sale de la dirección: lo
// fijamos para que no cambie según se use el desvío o no.
const storageKey = (() => {
  try {
    return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  } catch {
    return undefined;
  }
})();

export const supabase = createClient(SUPABASE_BASE_URL ?? '', supabaseAnonKey ?? '', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey,
  },
});
