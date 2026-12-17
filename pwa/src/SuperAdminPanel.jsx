import { useEffect, useMemo, useState } from 'react';
import { isPlatformAdmin, listRegistrosJefe } from './auth.js';
import { filterRegistros, formatPhone, splitRegistros } from './registros.js';

// Panel solo para el administrador del sistema: gestión de registros y
// activación. Cada jefe aparece con la información con la que se
// registró (nombre, teléfono, correo, fondo) y su código, separado en
// pendientes (sin pagar) y activados (pagaron). El código se entrega
// solo después del pago físico; el código ya usado no se muestra.
// Si isPlatformAdmin() no es verdadero, no se renderiza nada y ni
// siquiera se piden los registros (la RPC también rechaza).
function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-CU', { day: 'numeric', month: 'short', year: 'numeric' });
}

function RegistroCard({ row, copied, onCopy }) {
  const pendiente = !row.activado;
  return (
    <li className={`registro-card ${pendiente ? 'registro-pendiente' : 'registro-activado'}`}>
      <div className="registro-top">
        <span className="registro-nombre">{row.nombre || row.fondo || 'Sin nombre'}</span>
        <span className={`registro-badge ${pendiente ? 'badge-pendiente' : 'badge-activado'}`}>
          {pendiente ? 'Sin activar' : 'Activado ✓'}
        </span>
      </div>
      <p className="registro-meta">
        {formatPhone(row.telefono)}
        {row.email ? ` · ${row.email}` : ''}
      </p>
      <p className="registro-meta">
        Fondo: {row.fondo || 'Sin nombre'}
        {row.registrada_en ? ` · Registrado el ${formatDate(row.registrada_en)}` : ''}
        {pendiente && row.dias_restantes !== null && row.dias_restantes !== undefined
          ? ` · Le quedan ${row.dias_restantes} día${Number(row.dias_restantes) === 1 ? '' : 's'}`
          : ''}
        {!pendiente && row.activada_en ? ` · Activado el ${formatDate(row.activada_en)}` : ''}
      </p>
      {pendiente && row.codigo ? (
        <div className="registro-codigo-row">
          <strong className="registro-codigo" aria-label={`Código de activación ${row.codigo}`}>
            {row.codigo}
          </strong>
          <button className="btn btn-secondary" type="button" onClick={() => onCopy(row.codigo)}>
            {copied === row.codigo ? 'Copiado ✓' : 'Copiar código'}
          </button>
        </div>
      ) : null}
    </li>
  );
}

export default function SuperAdminPanel({ onBack }) {
  const [admin, setAdmin] = useState(null);
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState('');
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
        const data = await listRegistrosJefe();
        if (cancelled) return;
        setRows(Array.isArray(data) ? data : []);
      } catch {
        if (!cancelled) {
          setError('No se pudieron cargar los registros. Revisa tu conexión e inténtalo de nuevo.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const { pendientes, activados } = useMemo(
    () => splitRegistros(filterRegistros(rows, query)),
    [rows, query],
  );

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
      <h1 id="super-admin-title">Registros y códigos</h1>
      <p className="hint">
        Quién se registró, quién ya activó (pagó) y quién sigue pendiente.
        Entrega cada código solo a su jefe, después de que pague.
      </p>

      {loading ? (
        <p className="hint" role="status">Cargando registros…</p>
      ) : error ? (
        <p className="form-error" role="alert">{error}</p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="registro-buscar">Buscar</label>
            <input
              id="registro-buscar"
              name="registro-buscar"
              type="search"
              placeholder="Nombre, teléfono o correo"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <h2 className="registro-section-title">
            Pendientes de activación (sin pagar) · {pendientes.length}
          </h2>
          {pendientes.length === 0 ? (
            <p className="hint">Nadie pendiente de activación.</p>
          ) : (
            <ul className="registro-list">
              {pendientes.map((row) => (
                <RegistroCard key={row.org_id} row={row} copied={copied} onCopy={copyCode} />
              ))}
            </ul>
          )}

          <h2 className="registro-section-title">
            Activados (pagaron) · {activados.length}
          </h2>
          {activados.length === 0 ? (
            <p className="hint">Todavía no hay fondos activados.</p>
          ) : (
            <ul className="registro-list">
              {activados.map((row) => (
                <RegistroCard key={row.org_id} row={row} copied={copied} onCopy={copyCode} />
              ))}
            </ul>
          )}
        </>
      )}

      <div className="welcome-actions">
        <button className="btn btn-secondary" type="button" onClick={onBack}>
          Volver
        </button>
      </div>
    </section>
  );
}
