-- FONDO — Migración 0016: compra autónoma del trabajador
-- (decisión de Miguel, confirmada por Frank el 2026-12-17).
--
-- El trabajador puede registrar por sí mismo una COMPRA de divisa, sin
-- que el jefe tenga que mandarle una orden: pone quién le vende, la
-- moneda (no CUP), el monto y la tasa CUP por unidad; la base calcula
-- el equivalente en CUP y la compra se ejecuta al momento, sin
-- aprobación del jefe: +monto en la moneda, -equivalente en CUP en su
-- propia caja, sin comisiones. Solo compra: no hay venta ni entrega
-- autónomas, y el trabajador no puede asignarse dinero.
--
-- Se guarda como una orden tipo 'compra' ya 'completada', creada_por =
-- el propio trabajador, enlazada a su operación 'compra_divisa' y a
-- los dos movimientos. Así el Historial del jefe la muestra igual que
-- las demás compras (vendedor, moneda, monto, tasa, CUP, fecha) y el
-- campo nuevo `origen` distingue 'trabajador' de 'jefe'.
--
-- Seguridad e idempotencia:
--   * Solo un perfil rol 'trabajador' activo de un fondo activado.
--     El jefe recibe SOLO_TRABAJADOR; nadie compra para otro.
--   * p_id (orden) y p_operacion_id viajan desde el cliente y son la
--     llave de idempotencia: reenviar la misma compra (reintento u
--     offline) devuelve duplicada=true sin mover dinero otra vez.
--   * Sin CUP suficiente: SALDO_INSUFICIENTE y no se mueve nada. En
--     la cola offline queda pendiente con el error visible y se puede
--     reintentar cuando el jefe asigne fondo; nunca duplica.
--   * La RPC vieja registrar_operacion (compra/venta directa con
--     tasa_id, ya sin pantalla en la app) deja de estar disponible
--     para authenticated: la única compra autónoma es esta, y no hay
--     venta autónoma por ninguna ruta de la app.
-- Ejecutar después de 0015, una sola vez, en Supabase -> SQL Editor,
-- pegando este archivo completo sin editarlo a mano.

begin;

create or replace function public.registrar_compra_trabajador(
  p_id uuid,
  p_operacion_id uuid,
  p_vendedor_nombre text,
  p_vendedor_telefono text default null,
  p_vendedor_direccion text default null,
  p_moneda_id uuid default null,
  p_monto bigint default null,
  p_tasa numeric default null,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_codigo text;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_moneda public.monedas;
  v_base public.monedas;
  v_equivalente bigint;
  v_cuenta uuid;
  v_cuenta_base uuid;
  v_saldo bigint;
  v_existente public.ordenes;
  v_rows integer;
begin
  -- Solo el trabajador, y solo para su propia caja.
  if coalesce(public.mi_rol(), '') <> 'trabajador' then
    raise exception 'SOLO_TRABAJADOR' using errcode = 'P0001';
  end if;
  perform public.rpc_require_trabajador(v_org, v_actor);
  if exists (
    select 1 from public.organizaciones
    where id = v_org and activado = false
  ) then
    raise exception 'NO_ACTIVADO' using errcode = 'P0001';
  end if;

  if p_id is null or p_operacion_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_vendedor_nombre is null or trim(p_vendedor_nombre) = '' then
    raise exception 'VENDEDOR_INCOMPLETO' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_tasa is null or p_tasa <= 0 then
    raise exception 'TASA_INVALIDA' using errcode = 'P0001';
  end if;

  -- Idempotencia: la misma compra reenviada devuelve lo ya registrado.
  select * into v_existente from public.ordenes where id = p_id;
  if v_existente.id is not null then
    if v_existente.org_id = v_org
       and v_existente.creada_por = v_actor
       and v_existente.trabajador_id = v_actor
       and v_existente.tipo = 'compra' then
      return jsonb_build_object(
        'ok', true,
        'orden_id', v_existente.id,
        'codigo', v_existente.codigo,
        'estado', v_existente.estado,
        'tipo', 'compra',
        'origen', 'trabajador',
        'tasa', v_existente.tasa,
        'equivalente_cup', v_existente.equivalente_cup,
        'operacion_id', v_existente.operacion_id,
        'duplicada', true
      );
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.operaciones where id = p_operacion_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;
  if v_moneda.es_base then
    raise exception 'MONEDA_BASE_NO_OPERABLE' using errcode = 'P0001';
  end if;
  select * into v_base from public.rpc_moneda_base(v_org);
  if v_base.id is null then
    raise exception 'SIN_MONEDA_BASE' using errcode = 'P0001';
  end if;

  v_equivalente := round(
    (p_monto::numeric / power(10, v_moneda.decimales))
    * p_tasa
    * power(10, v_base.decimales)
  )::bigint;
  if v_equivalente is null or v_equivalente <= 0 then
    raise exception 'TOTAL_INVALIDO' using errcode = 'P0001';
  end if;

  v_cuenta := public.rpc_cuenta(v_org, p_moneda_id, v_actor);
  v_cuenta_base := public.rpc_cuenta(v_org, v_base.id, v_actor);
  -- Locks en orden fijo por id de cuenta, igual que confirmar orden.
  if v_cuenta < v_cuenta_base then
    perform public.rpc_lock_cuenta(v_cuenta);
    perform public.rpc_lock_cuenta(v_cuenta_base);
  else
    perform public.rpc_lock_cuenta(v_cuenta_base);
    perform public.rpc_lock_cuenta(v_cuenta);
  end if;

  v_saldo := public.rpc_saldo(v_cuenta_base);
  if v_saldo < v_equivalente then
    raise exception 'SALDO_INSUFICIENTE'
      using errcode = 'P0001',
            detail = jsonb_build_object(
              'saldo', v_saldo,
              'requerido', v_equivalente,
              'moneda_id', v_base.id,
              'puede_solicitar_fondo', true
            )::text;
  end if;

  v_codigo := 'ORD-' || to_char(v_ocurrio, 'YYMMDD') || '-' ||
              lpad(nextval('public.orden_codigo_seq')::text, 4, '0');

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    tasa_valor, total_cup, nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_operacion_id, v_org, 'compra_divisa', v_actor, p_moneda_id,
    p_monto, 1, p_tasa, v_equivalente,
    'Compra del trabajador ' || v_codigo, 'confirmada',
    v_ocurrio, v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values
    (v_org, p_operacion_id, v_cuenta, p_moneda_id, p_monto),
    (v_org, p_operacion_id, v_cuenta_base, v_base.id, -v_equivalente);

  insert into public.ordenes (
    id, org_id, codigo, creada_por, trabajador_id,
    beneficiario_nombre, beneficiario_telefono, beneficiario_direccion,
    moneda_id, monto, tipo, tasa, equivalente_cup, nota, estado,
    ocurrio_en, completada_en, completada_por, operacion_id, device_id
  ) values (
    p_id, v_org, v_codigo, v_actor, v_actor,
    trim(p_vendedor_nombre),
    nullif(trim(coalesce(p_vendedor_telefono, '')), ''),
    nullif(trim(coalesce(p_vendedor_direccion, '')), ''),
    p_moneda_id, p_monto, 'compra', p_tasa, v_equivalente,
    nullif(trim(coalesce(p_nota, '')), ''), 'completada',
    v_ocurrio, v_ocurrio, v_actor, p_operacion_id, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (
    v_org, p_id, 'completada', v_actor,
    'Compra registrada por el trabajador', v_ocurrio
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_compra_trabajador', 'ordenes', p_id,
    jsonb_build_object(
      'codigo', v_codigo,
      'operacion_id', p_operacion_id,
      'vendedor', trim(p_vendedor_nombre),
      'moneda_id', p_moneda_id,
      'monto', p_monto,
      'tasa', p_tasa,
      'equivalente_cup', v_equivalente
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_id,
    'codigo', v_codigo,
    'estado', 'completada',
    'tipo', 'compra',
    'origen', 'trabajador',
    'tasa', p_tasa,
    'equivalente_cup', v_equivalente,
    'operacion_id', p_operacion_id,
    'duplicada', false
  );
end;
$$;

revoke all on function public.registrar_compra_trabajador(uuid, uuid, text, text, text, uuid, bigint, numeric, text, timestamptz, uuid) from public, anon;
grant execute on function public.registrar_compra_trabajador(uuid, uuid, text, text, text, uuid, bigint, numeric, text, timestamptz, uuid) to authenticated, service_role;

-- Cierre de la ruta vieja de operaciones directas con tasa_id: sin
-- pantalla en la app desde el modelo 2.1, permitía venta autónoma del
-- trabajador llamando la RPC. Solo compra autónoma, por la RPC nueva.
revoke execute on function public.registrar_operacion(uuid, text, uuid, bigint, uuid, text, timestamptz, uuid, uuid) from authenticated;

-- Historial del jefe con el campo `origen` ('jefe' o 'trabajador'):
-- misma función de 0015, solo se añaden las dos columnas de origen.
create or replace function public.historial_jefe(
  p_limite integer default 50,
  p_desde timestamptz default null,
  p_tipo text default null,
  p_trabajador_id uuid default null,
  p_busqueda text default null,
  p_cursor_fecha timestamptz default null,
  p_cursor_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_limite integer;
  v_busqueda text;
  v_resultado jsonb;
begin
  perform public.rpc_require_boss();
  v_org := public.current_org_id();
  if v_org is null then
    raise exception 'No se encontró el fondo de tu cuenta.';
  end if;

  v_limite := least(greatest(coalesce(p_limite, 50), 1), 100);
  v_busqueda := nullif(btrim(coalesce(p_busqueda, '')), '');

  if p_tipo is not null and p_tipo not in ('compra','venta','entrega','asignado','desasignado') then
    raise exception 'Tipo de historial no válido.';
  end if;

  with base as (
    -- Órdenes confirmadas, fallidas y canceladas.
    select
      'orden:' || o.id::text as id,
      coalesce(o.completada_en, o.cancelada_en, o.actualizado_en, o.creada_en) as fecha,
      o.tipo as tipo,
      o.estado as estado,
      o.beneficiario_nombre as cliente,
      o.beneficiario_telefono as telefono,
      o.beneficiario_direccion as direccion,
      o.trabajador_id as trabajador_id,
      coalesce(pt.nombre, 'Sin trabajador') as trabajador,
      m.codigo as moneda,
      m.simbolo as simbolo,
      o.monto as monto_cents,
      o.tasa as tasa,
      o.equivalente_cup as equivalente_cup_cents,
      o.nota as nota,
      coalesce(o.motivo_fallo, o.motivo_cancelacion) as motivo,
      o.codigo as codigo,
      o.creada_en as creada_en,
      o.operacion_id as operacion_id,
      case when o.creada_por = o.trabajador_id then 'trabajador' else 'jefe' end as origen,
      (select e.nota from public.orden_eventos e where e.orden_id=o.id and e.estado='completada' order by e.creado_en desc limit 1) as resumen
    from public.ordenes o
    join public.monedas m on m.id = o.moneda_id
    left join public.perfiles pt on pt.id = o.trabajador_id
    where o.org_id = v_org
      and o.estado in ('completada','fallida','cancelada')

    union all

    -- Operaciones sin orden vinculada: asignado, desasignado y operaciones
    -- directas del trabajador. Si una operación nació de una orden ya
    -- aparece arriba como orden, así que aquí se excluye para no duplicar.
    select
      'operacion:' || op.id::text as id,
      coalesce(op.ocurrio_en, op.creada_en) as fecha,
      case op.tipo
        when 'venta_divisa' then 'venta'
        when 'compra_divisa' then 'compra'
        when 'pago_remesa' then 'entrega'
        when 'asignacion_fondo' then 'asignado'
        when 'devolucion_fondo' then 'desasignado'
      end as tipo,
      'completada' as estado,
      case when op.tipo in ('asignacion_fondo','devolucion_fondo')
        then coalesce(pt.nombre, 'Trabajador')
        else coalesce(nullif(btrim(op.nota), ''), 'Cliente')
      end as cliente,
      null::text as telefono,
      null::text as direccion,
      op.trabajador_id as trabajador_id,
      coalesce(pt.nombre, 'Sin trabajador') as trabajador,
      m.codigo as moneda,
      m.simbolo as simbolo,
      op.monto as monto_cents,
      op.tasa_valor as tasa,
      op.total_cup as equivalente_cup_cents,
      op.nota as nota,
      op.motivo_revision as motivo,
      null::text as codigo,
      op.creada_en as creada_en,
      op.id as operacion_id,
      case when op.creada_por = op.trabajador_id then 'trabajador' else 'jefe' end as origen,
      null::text as resumen
    from public.operaciones op
    join public.monedas m on m.id = op.moneda_id
    left join public.perfiles pt on pt.id = op.trabajador_id
    where op.org_id = v_org
      and op.estado = 'confirmada'
      and op.tipo in ('venta_divisa','compra_divisa','pago_remesa','asignacion_fondo','devolucion_fondo')
      and not exists (
        select 1 from public.ordenes o2
        where o2.org_id = v_org and o2.operacion_id = op.id
      )
  ),
  filtradas as (
    select * from base b
    where (p_desde is null or b.fecha >= p_desde)
      and (p_tipo is null or b.tipo = p_tipo)
      and (p_trabajador_id is null or b.trabajador_id = p_trabajador_id)
      and (v_busqueda is null or b.cliente ilike '%' || v_busqueda || '%')
  ),
  pagina as (
    select * from filtradas f
    where p_cursor_fecha is null
       or f.fecha < p_cursor_fecha
       or (f.fecha = p_cursor_fecha and f.id < coalesce(p_cursor_id, ''))
    order by f.fecha desc, f.id desc
    limit v_limite + 1
  ),
  totales as (
    select f.tipo, f.moneda, sum(f.monto_cents) as monto_cents, count(*) as cantidad
    from filtradas f
    where f.estado = 'completada'
      and f.tipo in ('compra','venta','entrega')
    group by f.tipo, f.moneda
  )
  select jsonb_build_object(
    'filas', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.fecha desc, p.id desc)
      from (select * from pagina order by fecha desc, id desc limit v_limite) p
    ), '[]'::jsonb),
    'hay_mas', (select count(*) > v_limite from pagina),
    'totales', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.tipo, t.moneda) from totales t
    ), '[]'::jsonb),
    'total_filas', (select count(*) from filtradas)
  ) into v_resultado;

  return v_resultado;
end;
$$;

revoke all on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text) from public;
grant execute on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text) to authenticated;

comment on function public.historial_jefe(integer, timestamptz, text, uuid, text, timestamptz, text)
  is 'Historial de solo lectura del fondo del jefe: órdenes terminadas y operaciones sin orden, sin duplicar, con filtros, totales y paginación.';

commit;

notify pgrst, 'reload schema';
