import { useEffect, useState } from 'react';
import {
  fetchActiveRates,
  fetchBalances,
  fetchWorkerOrders,
} from './realData.js';
import { getOfflineStatus, OFFLINE_STATUS_EVENT } from './offlineCache.js';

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
          error: error.message || 'No se pudieron cargar los datos reales.',
          balances: [],
          rates: [],
          orders: [],
        });
      }
    }

    load();
    function handleStatus() {
      if (navigator.onLine) load();
    }
    window.addEventListener(OFFLINE_STATUS_EVENT, handleStatus);
    window.addEventListener('online', handleStatus);

    return () => {
      active = false;
      window.removeEventListener(OFFLINE_STATUS_EVENT, handleStatus);
      window.removeEventListener('online', handleStatus);
    };
  }, [session.userId, session.role, session.orgId]);

  if (state.loading) {
    return <p className="hint real-loading">Cargando datos reales…</p>;
  }

  if (state.error) {
    return (
      <p className="form-error" role="alert">
        {state.error}
      </p>
    );
  }

  return (
    <div className="real-data">
      <section className="real-block" aria-labelledby="real-balances-title">
        <h2 id="real-balances-title">Saldos reales</h2>
        {state.balances.length === 0 ? (
          <p className="hint">No hay saldos visibles todavía.</p>
        ) : (
          <ul className="real-balances">
            {state.balances.map((balance) => (
              <li className="real-balance" key={balance.cuenta_id}>
                <div className="real-balance-info">
                  <span className="real-balance-name">{balance.nombre}</span>
                  <span className="real-balance-type">
                    {balance.tipo === 'central' ? 'Caja central' : 'Caja trabajador'}
                  </span>
                </div>
                <strong className="real-balance-value">
                  {balance.moneda_codigo} {formatCents(balance.saldo)}
                </strong>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="real-block" aria-labelledby="real-rates-title">
        <h2 id="real-rates-title">Tasa vigente</h2>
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
          <h2 id="real-orders-title">Mis órdenes</h2>
          {state.orders.length === 0 ? (
            <p className="hint">Aún no tienes órdenes.</p>
          ) : (
            <ul className="real-orders">
              {state.orders.map((order) => {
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
