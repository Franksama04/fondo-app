import { useEffect, useState } from 'react';

// La app detecta sola si hay conexión. No hay modo Local manual:
// - navigator.onLine dice si el dispositivo cree tener red.
// - Los eventos online/offline avisan cuando la red cambia.
// Sin conexión, las operaciones quedan en la cola de pendientes y se
// envían solas cuando vuelve internet (ver App.jsx y sync.js).
export function isOnline() {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function useOnlineStatus() {
  const [online, setOnline] = useState(() => isOnline());

  useEffect(() => {
    function handleOnline() {
      setOnline(true);
    }
    function handleOffline() {
      setOnline(false);
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return online;
}
