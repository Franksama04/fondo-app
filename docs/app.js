const $ = (id) => document.getElementById(id);
const SUPABASE = 'https://uxusqeyfhsxjlqikndgl.supabase.co';

async function check(url) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { method: 'GET', mode: 'cors', cache: 'no-store' });
    return { ok: true, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: String(e && e.message || e) };
  }
}

function fmt(res) {
  if (res.ok) return `✅ SÍ — responde, HTTP ${res.status}, ${res.ms} ms`;
  return `❌ NO — no responde (${res.error || 'sin conexión'})`;
}

async function run() {
  $('when').textContent = new Date().toLocaleString('es-CU');
  $('online').textContent = navigator.onLine ? 'sí' : 'no';
  $('conn').textContent = (navigator.connection && (navigator.connection.effectiveType || navigator.connection.type)) || 'no disponible';
  $('auth').textContent = 'probando…';
  $('rest').textContent = 'probando…';
  $('verdict').textContent = 'Probando…';

  const auth = await check(SUPABASE + '/auth/v1/health');
  $('auth').textContent = '';
  $('auth').innerHTML = fmt(auth);
  $('auth').className = auth.ok ? 'ok' : 'bad';

  const rest = await check(SUPABASE + '/rest/v1/');
  $('rest').textContent = '';
  $('rest').innerHTML = fmt(rest) + ' <small>(un 401 aquí también es bueno: significa que llegó al servidor y pidió login)</small>';
  $('rest').className = rest.ok ? 'ok' : 'bad';

  const v = $('verdict');
  if (!navigator.onLine) {
    v.innerHTML = '<span class="warn">Sin internet en el teléfono.</span> Enciende datos o Wi-Fi y prueba de nuevo. Sin internet no se puede saber si hace falta VPN.';
  } else if (auth.ok && rest.ok) {
    v.innerHTML = '<span class="ok">SÍ, la puedes usar sin VPN.</span> Supabase responde desde Cuba sin VPN, y esta página de Cloudflare también cargó sin VPN.';
  } else if (auth.ok || rest.ok) {
    v.innerHTML = '<span class="warn">PARCIAL: Supabase responde en parte sin VPN.</span> Uno de los dos endpoints falló, prueba de nuevo en otra hora o con Wi-Fi.';
  } else {
    v.innerHTML = '<span class="bad">NO, por ahora no llega sin VPN.</span> Supabase no responde con estos datos. Prueba con Wi-Fi, en otra hora, y si sigue fallando, hay que cambiar a dominio propio con proxy o a un VPS. No sigas con la app completa hasta resolver esto.';
  }
}

document.getElementById('testBtn').addEventListener('click', run);
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
run();
