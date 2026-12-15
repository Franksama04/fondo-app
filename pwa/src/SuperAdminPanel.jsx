import { useEffect, useState } from 'react';
import { isPlatformAdmin, listActivationCodes } from './auth.js';

// Panel solo para el administrador del sistema: lista los códigos de activación
// pendientes para copiarlos rápido, sin pasar por la pantalla de un jefe
// sin activar. Si isPlatformAdmin() no es verdadero, no se renderiza nada
// y ni siquiera se piden los códigos.
export default function SuperAdminPanel({ onBack }) {
  const [admin, setAdmin] = useState(null);
  const [codes, setCodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const isAdmin = await isPlatformAdmin();
        if (cancelled) return;
        setAdmin(isAdmin);
        if (!isAdmin) {
          setLoading(false);
          return;
        }
        const rows = await listActivationCodes();
        if (cancelled) return;
        const pending = (Array.isArray(rows) ? rows : []).filter(
          (row) => !row.estado || row.estado === 'pendiente',
        );
        setCodes(pending);
      } catch {
        if (!cancelled) {
          setError('No se pudieron cargar los códigos pendientes. Revisa tu conexión e inténtalo de nuevo.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function copyCode(code) {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopied(code);
  }

  if (admin === false) return null;

  return (
    <section className="card welcome" aria-labelledby="super-admin-title">
      <p className="brand">FONDO</p>
      <h1 id="super-admin-title">Panel de super admin</h1>
      <p className="hint">
        Códigos de activación pendientes. Pasa cada código solo a su jefe, después de que pague.
      </p>

      {loading ? (
        <p className="hint" role="status">Cargando códigos pendientes…</p>
      ) : error ? (
        <p className="form-error" role="alert">{error}</p>
      ) : codes.length === 0 ? (
        <p className="hint">No hay códigos pendientes de activación.</p>
      ) : (
        <ul className="real-balances">
          {codes.map((row) => {
            const fondo = row.fondo || row.org_nombre || 'Fondo sin nombre';
            const email = row.email || row.jefe_email || '';
            const dias = row.dias_restantes;
            return (
              <li className="real-balance" key={row.org_id || row.codigo}>
                <div className="real-balance-info">
                  <span className="real-balance-name">{fondo}</span>
                  <span className="real-balance-type">
                    {email}
                    {dias !== null && dias !== undefined
                      ? ` · ${dias} día${Number(dias) === 1 ? '' : 's'} restante${Number(dias) === 1 ? '' : 's'}`
                      : ''}
                  </span>
                  <strong className="real-balance-value">{row.codigo}</strong>
                </div>
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={() => copyCode(row.codigo)}
                >
                  {copied === row.codigo ? 'Copiado ✓' : 'Copiar código'}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="welcome-actions">
        <button className="btn btn-secondary" type="button" onClick={onBack}>
          Volver
        </button>
      </div>
    </section>
  );
}
