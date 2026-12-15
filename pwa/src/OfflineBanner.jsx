import { useEffect, useState } from 'react';
import { getOfflineStatus, OFFLINE_STATUS_EVENT, formatSavedAt } from './offlineCache.js';
import { countPendingItems, loadSyncQueue } from './syncQueue.js';

export default function OfflineBanner({ showWhenOnline = false }) {
  const [status, setStatus] = useState(() => getOfflineStatus());
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const [pendingCount, setPendingCount] = useState(() => countPendingItems(loadSyncQueue()));

  useEffect(() => {
    function refresh() {
      setStatus(getOfflineStatus());
      setOnline(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
      setPendingCount(countPendingItems(loadSyncQueue()));
    }
    window.addEventListener(OFFLINE_STATUS_EVENT, refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    window.addEventListener('storage', refresh);
    const id = setInterval(refresh, 2000);
    refresh();
    return () => {
      window.removeEventListener(OFFLINE_STATUS_EVENT, refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      window.removeEventListener('storage', refresh);
      clearInterval(id);
    };
  }, []);

  const savedText = formatSavedAt(status.savedAt);
  const showOffline = !online || status.usingCache;

  if (!showOffline && !showWhenOnline && pendingCount === 0) return null;

  return (
    <div className="offline-banner-wrap" aria-live="polite">
      {showOffline && (
        <p className="connection-note" role="status">
          Sin conexión. Mostrando los datos de la última vez que hubo conexión
          {savedText ? ` (${savedText})` : ''}. Lo que hagas se guardará en este equipo y se enviará al volver la conexión.
        </p>
      )}
      {pendingCount > 0 && (
        <p className="hint" role="status">
          Tienes {pendingCount} cambio(s) pendiente(s) de enviar. Se enviarán solos al volver la conexión.
        </p>
      )}
      {!showOffline && showWhenOnline && savedText && (
        <p className="hint" role="status">
          Datos guardados en este equipo. Última actualización: {savedText}.
        </p>
      )}
    </div>
  );
}
JS
