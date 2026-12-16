import { useEffect, useState } from 'react';
import {
  fetchActiveRates,
  fetchBalances,
  fetchWorkerOrders,
} from './realData.js';

const moneyFormatter = new Intl.NumberFormat('es-ES', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const rateFormatter = new Intl.NumberFormat('es-ES', {
  maximumFractionDigits: 6,
});

const ORDER_STATUS = {
  pendiente: { label: 'Pendiente', className: 'pending' },
  completada: { label: 'Completada', className: 'delivered' },
  fallida: { label: 'No se pudo', className: 'failed' },
  cancelada: { label: 'Cancelada', className: 'cancelled' },
};

function formatCents(cents) {
  const value = typeof cents === 'number' ? cents : Number(cents);
  if (!Number.isFinite(value)) return '—';
  return moneyFormatter.format(value / 100);
}

function formatRate(value) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? rateFormatter.format(number) : '—';
}

function currencyOf(row) {
  const moneda = row?.monedas;
  if (Array.isArray(moneda)) return moneda[0]?.codigo || '';
  return moneda?.codigo || '';
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-ES');
}

function groupBalances(balances) {
  const byWorker = new Map();
  for (const balance of balances) {
    const nombre = balance.nombre || 'Trabajador';
    if (!byWorker.has(nombre)) byWorker.set(nombre, { nombre, saldos: [] });
    byWorker.get(nombre).saldos.push(balance);
  }
  return [...byWorker.values()];
}

export default function RealSummary({ session }) {
  const [state, setState] = useState({
    loading: true,
    error: '',
    balances: [],
    rates: [],
    orders: [],
  });

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const scope = session?.userId ? { userId: session.userId, orgId: session.orgId || '' } : undefined;
        const [balances, rates] = await Promise.all([
          fetchBalances(scope),
          fetchActiveRates(scope),
        ]);

        let orders = [];
        if (session.role === 'trabajador') {
          orders = await fetchWorkerOrders(session.userId, scope);
        }

        if (!active) return;
        setState({ loading: false, error: '', balances, rates, orders });
      } catch (error) {
        if (!active) return;
        setState({
          loading: false,
          error: error.message || 'No se pudieron cargar tus datos.',
          balances: [],
          rates: [],
          orders: [],
        });
      }
    }

    load();
    // Solo recargar al volver la conexión: leer/guardar en caché emite
    // el evento de estado y recargar ahí crearía un bucle infinito.
    function handleOnline() {
      load();
    }
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
    };
  }, [session.userId, session.role, session.orgId]);

  if (state.loading) {
    return <p className="hint real-loading">Cargando tu panel…</p>;
  }

  if (state.error) {
    return (
      <p className="form-error" role="alert">
        {state.error}
      </p>
    );
  }

  // Sin caja central: solo se muestran las cajas de los trabajadores
  // (para el jefe, las de su equipo; para el trabajador, la suya).
  const visibleBalances = state.balances.filter((b) => b.tipo === 'trabajador');
  const sortedOrders = [...state.orders].sort(
    (a, b) =>
      (a.estado === 'pendiente' ? 0 : 1) - (b.estado === 'pendiente' ? 0 : 1) ||
      String(b.creada_en || '').localeCompare(String(a.creada_en || '')),
  );
  const pendingOrders = state.orders.filter((o) => o.estado === 'pendiente').length;

  return (
    <div className="real-data">
      <section className="real-block" aria-labelledby="real-balances-title">
        <h2 id="real-balances-title">{session.role === 'jefe' ? 'Dinero de tu equipo' : 'Mi dinero'}</h2>
        {visibleBalances.length === 0 ? (
          <p className="empty-state">
            {session.role === 'jefe'
              ? 'Todavía no hay cajas de trabajadores. Invita a tu primer trabajador y asígnale dinero: su caja aparecerá aquí.'
              : 'Todavía no tienes saldo. Cuando tu jefe te asigne dinero, aparecerá aquí.'}
          </p>
        ) : (
          <ul className="worker-cards">
            {groupBalances(visibleBalances).map((worker) => (
              <li className="worker-card" key={worker.nombre}>
                <span className="worker-card-name">
                  {session.role === 'jefe' ? worker.nombre : 'Mi caja'}
                </span>
                <span className="worker-card-balances">
                  {worker.saldos.map((balance) => (
                    <span className="balance-chip" key={balance.cuenta_id}>
                      <span className="balance-chip-code">{balance.moneda_codigo}</span>
                      <strong>{formatCents(balance.saldo)}</strong>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="real-block" aria-labelledby="real-rates-title">
        <h2 id="real-rates-title">Tasas vigentes</h2>
        {state.rates.length === 0 ? (
          <p className="hint">No hay tasa vigente registrada.</p>
        ) : (
          <ul className="real-rates">
            {state.rates.map((rate) => (
              <li className="real-rate" key={rate.moneda_id}>
                <strong>{currencyOf(rate) || 'DIVISA'}</strong>
                <span>
                  Compra {formatRate(rate.tasa_compra)} · Venta{' '}
                  {formatRate(rate.tasa_venta)} CUP
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {session.role === 'trabajador' && (
        <section className="real-block" aria-labelledby="real-orders-title">
          <h2 id="real-orders-title">
            Mis órdenes
            {pendingOrders > 0 ? ` · ${pendingOrders} pendiente(s)` : ''}
          </h2>
          {state.orders.length === 0 ? (
            <p className="empty-state">Aún no tienes órdenes. Cuando tu jefe te mande una, aparecerá aquí.</p>
          ) : (
            <ul className="real-orders">
              {sortedOrders.map((order) => {
                const status = ORDER_STATUS[order.estado] || {
                  label: order.estado,
                  className: 'pending',
                };

                return (
                  <li className="real-order" key={order.id}>
                    <div className="real-order-top">
                      <span className={`order-status order-status-${status.className}`}>
                        {status.label}
                      </span>
                      <strong className="real-order-amount">
                        {currencyOf(order) || ''} {formatCents(order.monto)}
                      </strong>
                    </div>
                    <span className="real-order-beneficiary">
                      {order.beneficiario_nombre}
                    </span>
                    <span className="real-order-meta">
                      {order.codigo} · {formatDate(order.creada_en)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
