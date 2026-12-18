import { useEffect, useState } from 'react';
import { loadSyncQueue, countPendingItems, SYNC_QUEUE_EVENT } from './syncQueue.js';
import { syncPendingItems } from './sync.js';

const TYPE_LABELS = {
  operacion: 'Operación',
  orden: 'Orden (ejemplo local)',
  orden_crear: 'Crear orden',
  orden_confirmar: 'Confirmar entrega',
  orden_fallida: 'No se pudo',
  orden_cancelar: 'Cancelar orden',
  solicitud_fondo: 'Solicitar fondo',
  resolver_fondo: 'Resolver fondo',
  arqueo: 'Registro de la versión anterior',
};

const STATUS_LABELS = {
  pendiente: 'Pendiente',
  sincronizado: 'Sincronizado',
  error: 'Error',
};

const numberFormatter = new Intl.NumberFormat('es-ES', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCents(cents) {
  return numberFormatter.format(cents / 100);
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

function describeItem(item) {
  const data = item.data || {};

  if (item.type === 'operacion') {
    // Formato nuevo (real, RPC): tipo venta_divisa/compra_divisa, monto en
    // centavos de la moneda. Formato viejo (ejemplo local): buy/sell + usdCents.
    if (data.tipo) {
      const operationLabel =
        data.tipo === 'venta_divisa' ? 'Venta' : data.tipo === 'compra_divisa' ? 'Compra' : 'Operación';
      return `${operationLabel} ${formatCents(data.monto ?? 0)} · pendiente de enviar por RPC`;
    }
    const operationLabel = data.type === 'buy' ? 'Compra' : 'Venta';
    return `${operationLabel} ${formatCents(data.usdCents ?? 0)} USD · ${data.rate ?? '—'} CUP/USD`;
  }

  if (item.type === 'orden') {
    return `${data.beneficiary || 'Sin beneficiario'} · ${data.currency || '—'} ${formatCents(
      data.amountCents ?? 0,
    )} · ejemplo local, no se envía a la nube`;
  }

  // Pendientes reales de órdenes y fondo: la etiqueta se guardó al crearlos.
  if (
    item.type === 'orden_crear' ||
    item.type === 'orden_confirmar' ||
    item.type === 'orden_fallida' ||
    item.type === 'orden_cancelar' ||
    item.type === 'solicitud_fondo' ||
    item.type === 'resolver_fondo'
  ) {
    const extra =
      item.type === 'orden_crear' && data.monto
        ? ` · ${formatCents(data.monto)}`
        : item.type === 'solicitud_fondo' && data.monto
          ? ` · ${formatCents(data.monto)}`
          : '';
    return `${data.etiqueta || 'Orden real'}${extra} · pendiente de enviar por RPC`;
  }

  if (item.type === 'arqueo') {
    return `Contado ${formatCents(data.monto_contado ?? 0)} · registro de la versión anterior, ya no se envía`;
  }

  return 'Registro local';
}

export default function Sync({ onBack }) {
  const [queue, setQueue] = useState(() => loadSyncQueue());
  const [message, setMessage] = useState('');
  const [syncing, setSyncing] = useState(false);

  const pendingCount = countPendingItems(queue);
  const syncedCount = queue.filter((item) => item.status === 'sincronizado').length;
  const errorCount = queue.filter((item) => item.status === 'error' || item.error).length;
  const pendingWithError = queue.some(
    (item) => item.status === 'pendiente' && item.error,
  );

  // Estado, no tarea: al abrir esta pantalla la cola se intenta enviar
  // sola (igual que al abrir la app y al volver la conexión). El botón
  // de reintento solo aparece si algo quedó pendiente con error.
  useEffect(() => {
    let active = true;
    async function autoSync() {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (active) setQueue(loadSyncQueue());
        return;
      }
      setSyncing(true);
      try {
        const result = await syncPendingItems();
        if (active) {
          setQueue(result.queue);
          setMessage(result.message);
        }
      } catch {
        if (active) setQueue(loadSyncQueue());
      } finally {
        if (active) setSyncing(false);
      }
    }
    autoSync();
    function handleQueue() {
      setQueue(loadSyncQueue());
      autoSync();
    }
    window.addEventListener(SYNC_QUEUE_EVENT, handleQueue);
    window.addEventListener('online', autoSync);
    return () => {
      active = false;
      window.removeEventListener(SYNC_QUEUE_EVENT, handleQueue);
      window.removeEventListener('online', autoSync);
    };
  }, []);

  async function handleSync() {
    setSyncing(true);
    setMessage('');

    try {
      const result = await syncPendingItems({ force: true });
      setQueue(result.queue);
      setMessage(result.message);
    } catch {
      // Ante un fallo inesperado se recarga la cola: nunca se borra desde la UI.
      setQueue(loadSyncQueue());
      setMessage('No se pudo sincronizar. Los pendientes siguen guardados.');
    } finally {
      setSyncing(false);
    }
  }

  const visibleQueue = [...queue].reverse();

  return (
    <section className="card sync" aria-labelledby="sync-title">
      <div className="sync-header">
        <div>
          <p className="brand">FONDO</p>
          <h1 id="sync-title">Sincronización</h1>
          <p className="hint">
            La sincronización es automática: lo pendiente se envía solo al
            abrir la app, al recuperar conexión y tras cada acción. Aquí
            solo ves el estado; no tienes que tocar ningún botón.
          </p>
        </div>
        <button className="btn btn-secondary btn-small" type="button" onClick={onBack}>
          Volver
        </button>
      </div>

      <section className="sync-summary" aria-label="Resumen de la cola">
        <div className="sync-count sync-count-pending">
          <span className="sync-count-label">Pendientes</span>
          <strong className="sync-count-value">{pendingCount}</strong>
        </div>
        <div className="sync-count">
          <span className="sync-count-label">Enviados</span>
          <strong className="sync-count-value">{syncedCount}</strong>
        </div>
        <div className="sync-count">
          <span className="sync-count-label">Con error</span>
          <strong className="sync-count-value">{errorCount}</strong>
        </div>
      </section>

      <p className="hint" role="status">
        {syncing
          ? 'Enviando pendientes…'
          : pendingCount > 0
            ? 'Pendientes guardados en este equipo: se enviarán solos cuando haya conexión.'
            : 'Todo enviado.'}
      </p>

      {pendingWithError && (
        <button
          className="btn btn-secondary sync-button"
          type="button"
          onClick={handleSync}
          disabled={syncing}
        >
          {syncing ? 'Reintentando…' : 'Reintentar ahora'}
        </button>
      )}

      {message && (
        <p
          className={message.startsWith('Sin conexión') ? 'form-error feedback' : 'form-success feedback'}
          role="status"
          aria-live="polite"
        >
          {message}
        </p>
      )}

      <section className="sync-list" aria-labelledby="sync-list-title">
        <h2 id="sync-list-title">Cola de pendientes</h2>

        {visibleQueue.length === 0 ? (
          <p className="hint">No hay operaciones ni órdenes en la cola.</p>
        ) : (
          <ul>
            {visibleQueue.map((item) => (
              <li className="sync-item" key={item.id}>
                <div className="sync-item-top">
                  <span className="sync-item-type">{TYPE_LABELS[item.type] || item.type}</span>
                  <span className={`sync-status sync-status-${item.status}`}>
                    {STATUS_LABELS[item.status] || item.status}
                  </span>
                </div>
                <p className="sync-item-detail">{describeItem(item)}</p>
                <p className="sync-item-meta">
                  Creado: {formatDate(item.createdAt)} · Intentos: {item.attempts}
                  {item.syncedAt ? ` · Sincronizado: ${formatDate(item.syncedAt)}` : ''}
                </p>
                {item.error && (
                  <p className="sync-item-error" role="alert">
                    {item.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
