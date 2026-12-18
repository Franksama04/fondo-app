import { createClient } from '@supabase/supabase-js';

// Las credenciales se leen únicamente de import.meta.env. Nunca se escriben
// una URL ni una clave en el código. Sin configuración, la app sigue local.
function getSupabaseConfig() {
  const env = import.meta.env || {};
  const url = typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL.trim() : '';
  const anonKey =
    typeof env.VITE_SUPABASE_ANON_KEY === 'string'
      ? env.VITE_SUPABASE_ANON_KEY.trim()
      : '';

  if (!url || !anonKey) return null;

  return {
    url: url.replace(/\/+$/, ''),
    anonKey,
  };
}

const config = getSupabaseConfig();

// Calentar la conexión con Supabase en cuanto arranca la app: con
// mala señal, el saludo TLS/DNS hecho por adelantado ahorra el
// primer viaje completo cuando el usuario toca algo.
if (config && typeof document !== 'undefined') {
  try {
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = config.url;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  } catch {
    // Sin preconnect la app funciona igual, solo un poco más lenta.
  }
}

// Tiempo máximo por petición: con internet muy malo una petición
// colgada puede tardar minutos y la pantalla parece muerta. Las
// lecturas cortan a los 15s (la copia local ya se mostró antes) y
// las escrituras a los 25s; al cortar, la cola de sincronización
// reintenta con espera creciente y la clave de idempotencia evita
// duplicar la operación. Se respeta la señal de cancelación que
// ya traiga la petición (por ejemplo, la de la copia local).
function fetchConTimeout(input, init = {}) {
  const method = String(init.method || input?.method || 'GET').toUpperCase();
  const timeoutMs = method === 'GET' || method === 'HEAD' ? 15000 : 25000;
  if (typeof AbortController === 'undefined') return fetch(input, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const original = init.signal;
  if (original) {
    if (original.aborted) controller.abort();
    else original.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

export const supabase = config
  ? createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
      global: { fetch: fetchConTimeout },
    })
  : null;

export const hasSupabase = Boolean(supabase);

export const SUPABASE_OFFLINE_MESSAGE =
  'Sin conexión: no se puede entrar ahora. Si ya entraste antes, tus operaciones quedan pendientes y se envían solas cuando vuelva internet.';
