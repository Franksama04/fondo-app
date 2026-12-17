-- FONDO — Migración 0013: órdenes de compra, venta y entrega con la
-- tasa escrita en la propia orden (decisión de Frank, 2026-12-17,
-- caso de uso aprobado con el cliente).
--
-- Modelo nuevo de órdenes (jefe -> trabajador):
--   * tipo 'venta':   el trabajador entrega al cliente el monto en la
--                     moneda de la orden y cobra monto*tasa en CUP.
--                     Al confirmar: -monto moneda, +equivalente CUP.
--   * tipo 'compra':  el trabajador recibe el monto en la moneda y
--                     paga monto*tasa en CUP al cliente.
--                     Al confirmar: +monto moneda, -equivalente CUP.
--                     Sin CUP suficiente se RECHAZA (SALDO_INSUFICIENTE)
--                     sin mover nada.
--   * tipo 'entrega': sin tasa. Al confirmar solo se resta el monto de
--                     la moneda en la caja del trabajador. Sin saldo
--                     suficiente se RECHAZA sin mover nada.
-- La tasa la escribe el jefe EN LA ORDEN al crearla (ej. 100 USD a
-- 960); ya no hay apartado de tasas ni tasa general que cambiar a
-- diario. La tabla tasas_cambio y su historial NO se borran: la app
-- simplemente deja de exponerla.
--
-- Representación exacta (sin flotantes):
--   * ordenes.monto sigue en unidades menores (centavos) de la moneda.
--   * ordenes.tasa es numeric(18,6): CUP por 1 unidad de la moneda,
--     igual que tasas_cambio.tasa_compra/tasa_venta y
--     operaciones.tasa_valor.
--   * ordenes.equivalente_cup es bigint en centavos de CUP, calculado
--     al crear la orden con la misma fórmula de registrar_operacion:
--       round(monto / 10^decimales_moneda * tasa * 10^decimales_base)
--     Ejemplos exactos: 100 USD a 960 -> 9.600.000 centavos =
--     96.000 CUP; 80 USD a 940 -> 7.520.000 centavos = 75.200 CUP.
--   * En 'entrega', tasa y equivalente_cup quedan null siempre.
-- Las órdenes viejas (sin tipo) quedan como 'entrega', que es lo que
-- eran: confirmar restaba el monto de la caja del trabajador.
--
-- crear_orden gana p_tipo (default 'entrega') y p_tasa (default null)
-- al final: las llamadas viejas con los 10 parámetros nombrados de
-- 0012 siguen funcionando y crean una entrega. La firma vieja de 10
-- argumentos se BORRA primero: si quedaran las dos, una llamada con
-- 10 argumentos sería ambigua ("function is not unique"), igual que
-- pasó en 0009 con confirmar_entrega_orden.
-- confirmar_entrega_orden mantiene su firma de 0009 y aplica los
-- movimientos según el tipo, con los mismos locks, idempotencia y
-- manejo de conflicto de cancelación.
-- Ejecutar después de 0012, una sola vez, en Supabase -> SQL Editor,
-- pegando este archivo completo sin editarlo a mano.

begin;

alter table public.ordenes
  add column if not exists tipo text not null default 'entrega',
  add column if not exists tasa numeric(18,6),
  add column if not exists equivalente_cup bigint;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'ordenes_tipo_valido'
      and conrelid = 'public.ordenes'::regclass
  ) then
    alter table public.ordenes
      add constraint ordenes_tipo_valido
      check (tipo in ('compra', 'venta', 'entrega'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'ordenes_tasa_segun_tipo'
      and conrelid = 'public.ordenes'::regclass
  ) then
    alter table public.ordenes
      add constraint ordenes_tasa_segun_tipo
      check (
        (tipo = 'entrega' and tasa is null and equivalente_cup is null)
        or (tipo in ('compra', 'venta')
            and tasa is not null and tasa > 0
            and equivalente_cup is not null and equivalente_cup > 0)
      );
  end if;
end;
$$;

-- La operación que confirma una compra/venta lleva la tasa DE LA ORDEN
-- (tasa_valor + total_cup), sin fila en tasas_cambio: tasa_id pasa a
-- ser opcional. El historial viejo con tasa_id sigue válido.
alter table public.operaciones
  drop constraint if exists operaciones_tasa_requerida;
alter table public.operaciones
  add constraint operaciones_tasa_requerida
  check (
    tipo not in ('venta_divisa', 'compra_divisa')
    or (tasa_valor is not null and tasa_valor > 0
        and total_cup is not null and total_cup > 0)
  );

-- Resultado de una orden: ahora incluye tipo, tasa y equivalente.
create or replace function public.rpc_resultado_orden(p_id uuid, p_org uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'ok', true,
    'orden_id', o.id,
    'codigo', o.codigo,
    'estado', o.estado,
    'tipo', o.tipo,
    'trabajador_id', o.trabajador_id,
    'moneda_id', o.moneda_id,
    'monto', o.monto,
    'tasa', o.tasa,
    'equivalente_cup', o.equivalente_cup,
    'operacion_id', o.operacion_id,
    'conflicto', o.conflicto,
    'motivo_fallo', o.motivo_fallo,
    'motivo_cancelacion', o.motivo_cancelacion,
    'duplicada', true
  )
  from public.ordenes o
  where o.id = p_id and o.org_id = p_org;
$$;

-- La firma de 10 argumentos de 0012 queda sustituida por esta de 12
-- (p_tipo y p_tasa opcionales al final). Borrar la vieja primero para
-- que las llamadas viejas no sean ambiguas.
drop function if exists public.crear_orden(
  uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid
);

create or replace function public.crear_orden(
  p_id uuid,
  p_trabajador_id uuid,
  p_beneficiario_nombre text,
  p_beneficiario_telefono text,
  p_beneficiario_direccion text,
  p_moneda_id uuid,
  p_monto bigint,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null,
  p_tipo text default 'entrega',
  p_tasa numeric default null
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
  v_tipo text := coalesce(nullif(trim(coalesce(p_tipo, '')), ''), 'entrega');
  v_moneda public.monedas;
  v_base public.monedas;
  v_tasa numeric;
  v_equivalente bigint;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;
  if v_tipo not in ('compra', 'venta', 'entrega') then
    raise exception 'TIPO_INVALIDO' using errcode = 'P0001';
  end if;
  -- Solo el nombre del beneficiario es obligatorio. Teléfono, dirección
  -- y nota son opcionales (p. ej. un cliente fijo ya conocido).
  if p_beneficiario_nombre is null or trim(p_beneficiario_nombre) = '' then
    raise exception 'BENEFICIARIO_INCOMPLETO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);

  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_tipo in ('compra', 'venta') then
    -- La tasa va en la orden, escrita por el jefe: obligatoria y > 0.
    if p_tasa is null or p_tasa <= 0 then
      raise exception 'TASA_INVALIDA' using errcode = 'P0001';
    end if;
    if v_moneda.es_base then
      raise exception 'MONEDA_BASE_NO_OPERABLE' using errcode = 'P0001';
    end if;
    select * into v_base from public.rpc_moneda_base(v_org);
    if v_base.id is null then
      raise exception 'SIN_MONEDA_BASE' using errcode = 'P0001';
    end if;
    v_tasa := p_tasa;
    v_equivalente := round(
      (p_monto::numeric / power(10, v_moneda.decimales))
      * v_tasa
      * power(10, v_base.decimales)
    )::bigint;
    if v_equivalente is null or v_equivalente <= 0 then
      raise exception 'TOTAL_INVALIDO' using errcode = 'P0001';
    end if;
  else
    -- Entrega: sin tasa, aunque la llamada traiga una se descarta.
    v_tasa := null;
    v_equivalente := null;
  end if;

  perform public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);
  if v_tipo in ('compra', 'venta') then
    perform public.rpc_cuenta(v_org, v_base.id, p_trabajador_id);
  end if;

  if exists (select 1 from public.ordenes where id = p_id and org_id = v_org) then
    return public.rpc_resultado_orden(p_id, v_org);
  end if;
  if exists (select 1 from public.ordenes where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  v_codigo := 'ORD-' || to_char(v_ocurrio, 'YYMMDD') || '-' ||
              lpad(nextval('public.orden_codigo_seq')::text, 4, '0');

  insert into public.ordenes (
    id, org_id, codigo, creada_por, trabajador_id,
    beneficiario_nombre, beneficiario_telefono, beneficiario_direccion,
    moneda_id, monto, tipo, tasa, equivalente_cup,
    nota, estado, ocurrio_en, device_id
  ) values (
    p_id, v_org, v_codigo, v_actor, p_trabajador_id,
    trim(p_beneficiario_nombre), nullif(trim(coalesce(p_beneficiario_telefono, '')), ''), nullif(trim(coalesce(p_beneficiario_direccion, '')), ''),
    p_moneda_id, p_monto, v_tipo, v_tasa, v_equivalente,
    p_nota, 'pendiente', v_ocurrio, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_orden(p_id, v_org);
  end if;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (v_org, p_id, 'pendiente', v_actor, 'Orden creada', v_ocurrio);

  perform public.rpc_auditar(
    v_org, v_actor, 'crear_orden', 'ordenes', p_id,
    jsonb_build_object(
      'codigo', v_codigo,
      'tipo', v_tipo,
      'trabajador_id', p_trabajador_id,
      'moneda_id', p_moneda_id,
      'monto', p_monto,
      'tasa', v_tasa,
      'equivalente_cup', v_equivalente
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_id,
    'codigo', v_codigo,
    'estado', 'pendiente',
    'tipo', v_tipo,
    'tasa', v_tasa,
    'equivalente_cup', v_equivalente,
    'duplicada', false
  );
end;
$$;

-- Confirmar una orden aplica los movimientos según su tipo. Misma
-- firma de 0009 (con p_resumen opcional): el cliente no cambia.
create or replace function public.confirmar_entrega_orden(
  p_id uuid,
  p_orden_id uuid,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null,
  p_resumen text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_orden public.ordenes;
  v_tipo text;
  v_base public.monedas;
  v_cuenta uuid;
  v_cuenta_base uuid;
  v_saldo bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_conflicto boolean := false;
  v_operacion_estado text := 'confirmada';
  v_motivo_revision text;
  v_operacion_tipo text;
  v_signo smallint;
  v_rows integer;
begin
  if p_id is null or p_orden_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;

  select * into v_orden
  from public.ordenes
  where id = p_orden_id and org_id = v_org
  for update;

  if v_orden.id is null then
    raise exception 'ORDEN_NO_EXISTE' using errcode = 'P0001';
  end if;

  if v_orden.trabajador_id <> v_actor then
    raise exception 'SOLO_TRABAJADOR_ASIGNADO' using errcode = 'P0001';
  end if;

  v_tipo := coalesce(v_orden.tipo, 'entrega');

  if v_orden.estado = 'completada' then
    return jsonb_build_object(
      'ok', true,
      'orden_id', v_orden.id,
      'estado', v_orden.estado,
      'tipo', v_tipo,
      'equivalente_cup', v_orden.equivalente_cup,
      'operacion_id', v_orden.operacion_id,
      'duplicada', true
    );
  end if;
  -- Conflicto de sincronización: la entrega ocurrió antes de la cancelación,
  -- pero el servidor recibió primero la cancelación. La entrega manda.
  if v_orden.estado = 'cancelada' then
    if v_orden.cancelada_en is null or v_ocurrio >= v_orden.cancelada_en then
      raise exception 'ORDEN_CANCELADA' using errcode = 'P0001';
    end if;
    v_conflicto := true;
    v_operacion_estado := 'revisar';
    v_motivo_revision := 'CONFLICTO_CANCELACION';
  elsif v_orden.estado <> 'pendiente' then
    raise exception 'ORDEN_NO_PENDIENTE' using errcode = 'P0001';
  end if;

  if v_tipo in ('compra', 'venta')
     and (v_orden.tasa is null or v_orden.equivalente_cup is null) then
    raise exception 'TASA_INVALIDA' using errcode = 'P0001';
  end if;

  v_cuenta := public.rpc_cuenta(v_org, v_orden.moneda_id, v_orden.trabajador_id);
  if v_tipo in ('compra', 'venta') then
    select * into v_base from public.rpc_moneda_base(v_org);
    if v_base.id is null then
      raise exception 'SIN_MONEDA_BASE' using errcode = 'P0001';
    end if;
    v_cuenta_base := public.rpc_cuenta(v_org, v_base.id, v_orden.trabajador_id);
    -- Locks en orden fijo por id de cuenta: dos confirmaciones a la vez
    -- sobre las mismas cajas no se bloquean entre sí.
    if v_cuenta < v_cuenta_base then
      perform public.rpc_lock_cuenta(v_cuenta);
      perform public.rpc_lock_cuenta(v_cuenta_base);
    else
      perform public.rpc_lock_cuenta(v_cuenta_base);
      perform public.rpc_lock_cuenta(v_cuenta);
    end if;
  else
    perform public.rpc_lock_cuenta(v_cuenta);
  end if;

  -- Fondo suficiente según el tipo. Sin fondo se RECHAZA y no se mueve
  -- nada (salvo el conflicto de cancelación de 0009, que se registra
  -- en 'revisar' porque la entrega ya ocurrió en el mundo real).
  if v_tipo = 'compra' then
    v_saldo := public.rpc_saldo(v_cuenta_base);
    if v_saldo < v_orden.equivalente_cup then
      if v_conflicto then
        v_operacion_estado := 'revisar';
        v_motivo_revision := concat_ws('; ', v_motivo_revision, 'SALDO_INSUFICIENTE');
      else
        raise exception 'SALDO_INSUFICIENTE'
          using errcode = 'P0001',
                detail = jsonb_build_object(
                  'saldo', v_saldo,
                  'requerido', v_orden.equivalente_cup,
                  'moneda_id', v_base.id,
                  'puede_solicitar_fondo', true
                )::text;
      end if;
    end if;
  else
    -- venta y entrega: el trabajador entrega la moneda de la orden.
    v_saldo := public.rpc_saldo(v_cuenta);
    if v_saldo < v_orden.monto then
      if v_conflicto then
        v_operacion_estado := 'revisar';
        v_motivo_revision := concat_ws('; ', v_motivo_revision, 'SALDO_INSUFICIENTE');
      else
        raise exception 'SALDO_INSUFICIENTE'
          using errcode = 'P0001',
                detail = jsonb_build_object(
                  'saldo', v_saldo,
                  'requerido', v_orden.monto,
                  'moneda_id', v_orden.moneda_id,
                  'puede_solicitar_fondo', true
                )::text;
      end if;
    end if;
  end if;

  v_operacion_tipo := case v_tipo
    when 'venta' then 'venta_divisa'
    when 'compra' then 'compra_divisa'
    else 'pago_remesa'
  end;
  v_signo := case when v_tipo = 'entrega' then -1 else 1 end;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    tasa_valor, total_cup,
    nota, estado, motivo_revision, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, v_operacion_tipo, v_orden.trabajador_id, v_orden.moneda_id,
    v_orden.monto, v_signo,
    case when v_tipo in ('compra', 'venta') then v_orden.tasa end,
    case when v_tipo in ('compra', 'venta') then v_orden.equivalente_cup end,
    'Orden ' || v_orden.codigo, v_operacion_estado,
    v_motivo_revision, v_ocurrio, v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  if v_tipo = 'venta' then
    insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
    values
      (v_org, p_id, v_cuenta, v_orden.moneda_id, -v_orden.monto),
      (v_org, p_id, v_cuenta_base, v_base.id, v_orden.equivalente_cup);
  elsif v_tipo = 'compra' then
    insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
    values
      (v_org, p_id, v_cuenta, v_orden.moneda_id, v_orden.monto),
      (v_org, p_id, v_cuenta_base, v_base.id, -v_orden.equivalente_cup);
  else
    insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
    values (v_org, p_id, v_cuenta, v_orden.moneda_id, -v_orden.monto);
  end if;

  update public.ordenes
  set estado = 'completada',
      completada_en = v_ocurrio,
      completada_por = v_actor,
      operacion_id = p_id,
      conflicto = v_conflicto
  where id = p_orden_id;

  insert into public.orden_eventos (org_id, orden_id, estado, por, nota, ocurrio_en)
  values (
    v_org, p_orden_id, 'completada', v_actor,
    (case
      when v_conflicto then 'Orden confirmada después de una cancelación; revisar'
      when v_tipo = 'venta' then 'Venta confirmada'
      when v_tipo = 'compra' then 'Compra confirmada'
      else 'Entrega confirmada'
    end || coalesce(': ' || nullif(trim(p_resumen), ''), '')),
    v_ocurrio
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'confirmar_orden', 'ordenes', p_orden_id,
    jsonb_build_object(
      'operacion_id', p_id,
      'tipo', v_tipo,
      'monto', v_orden.monto,
      'tasa', v_orden.tasa,
      'equivalente_cup', v_orden.equivalente_cup,
      'conflicto', v_conflicto,
      'motivo_revision', v_motivo_revision,
      'resumen', nullif(trim(coalesce(p_resumen, '')), '')
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_orden_id,
    'estado', 'completada',
    'tipo', v_tipo,
    'equivalente_cup', v_orden.equivalente_cup,
    'operacion_id', p_id,
    'operacion_estado', v_operacion_estado,
    'conflicto', v_conflicto,
    'duplicada', false
  );
end;
$$;

revoke all on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid, text, numeric) from public, anon;
revoke all on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid, text) from public, anon;

grant execute on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid, text, numeric) to authenticated, service_role;
grant execute on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid, text) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
