// Registro de jefes y panel del administrador del sistema.
//
// Teléfono del jefe: OBLIGATORIO para registros nuevos desde la app
// (el administrador lo necesita para contactar y cobrar). En la base
// de datos es opcional (registrar_jefe acepta p_telefono null) para no
// romper cuentas viejas sin teléfono ni la recuperación de una cuenta
// cuyo fondo no se creó; en el panel esas se ven como «sin teléfono».

// Normaliza un móvil cubano: acepta +53, espacios y guiones, y devuelve
// los 8 dígitos (empiezan por 5). Devuelve '' si no es válido.
export function normalizeCubanPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('53')) digits = digits.slice(2);
  return /^5\d{7}$/.test(digits) ? digits : '';
}

export function formatPhone(value) {
  const phone = normalizeCubanPhone(value);
  if (!phone) return 'Sin teléfono';
  return `+53 ${phone.slice(0, 4)} ${phone.slice(4)}`;
}

// Separa los registros del panel en pendientes (sin pagar) y activados
// (pagaron). Pendientes: los que menos días les quedan primero, para
// cobrar antes de que venzan. Activados: activación más reciente primero.
export function splitRegistros(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const pendientes = list
    .filter((row) => !row.activado)
    .sort((a, b) => (a.dias_restantes ?? 99) - (b.dias_restantes ?? 99));
  const activados = list
    .filter((row) => row.activado)
    .sort((a, b) => String(b.activada_en || '').localeCompare(String(a.activada_en || '')));
  return { pendientes, activados };
}

export function filterRegistros(rows, query) {
  const list = Array.isArray(rows) ? rows : [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list;
  const qDigits = q.replace(/\D/g, '');
  return list.filter((row) => {
    const haystack = [row.nombre, row.fondo, row.email, row.telefono]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (haystack.includes(q)) return true;
    return qDigits.length >= 3 && String(row.telefono || '').includes(qDigits);
  });
}
