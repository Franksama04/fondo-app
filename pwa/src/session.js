const SESSION_KEY = 'fondo.session.v1';

function createLocalToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;

    const data = JSON.parse(raw);
    if (
      !data ||
      typeof data.phone !== 'string' ||
      !/^\d{8}$/.test(data.phone) ||
      typeof data.token !== 'string' ||
      !data.token
    ) {
      return null;
    }

    return { phone: data.phone, token: data.token };
  } catch {
    return null;
  }
}

export function createSession(phone) {
  // La sesión local de prueba solo guarda el teléfono y un token. El PIN nunca se guarda.
  const session = { phone, token: createLocalToken() };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}
