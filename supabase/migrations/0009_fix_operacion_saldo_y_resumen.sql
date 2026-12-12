-- FONDO — Corrección 0009: dos agujeros encontrados por las pruebas de
-- flujo completo con PGlite (noche 2026-12-10, datos de mentira).
--
-- 1) registrar_operacion (0004) ejecutaba la operación aunque no hubiera
--    fondo: la marcaba estado='revisar' pero igual insertaba operación y
--    movimientos. Una venta de 999.999,99 USD con solo 500 USD en caja
--    dejaba la caja en -999.499,99 USD y acreditaba ~990.000.000 CUP
--    que no existían. Ahora, sin fondo suficiente, la RPC RECHAZA con
--    SALDO_INSUFICIENTE (igual que confirmar_entrega_orden) y no mueve
--    nada. La tasa desactualizada y la hora dudosa siguen en 'revisar'.
-- 2) confirmar_entrega_orden (0006) no tenía dónde guardar el resumen de
--    entrega que exige la regla 5 (quedaba solo en el teléfono). Nuevo
--    parámetro opcional p_resumen: se guarda en orden_eventos.nota y en
--    auditoría. Opcional para no romper llamadas viejas; la app debe
--    pasarlo (pendiente en el front: realOrders.js sendConfirmRpc).
-- Ejecutar después de 0008, una sola vez, en Supabase → SQL Editor.

begin;

create or replace function public.registrar_operacion(
  p_id uuid,
  p_tipo text,
  p_moneda_id uuid,
  p_monto bigint,
  p_tasa_id uuid,
  p_nota text default null,
  p_ocurrio_en timestamptz default now(),
  p_device_id uuid default null,
  p_trabajador_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid := public.rpc_require_org();
  v_actor uuid := auth.uid();
  v_es_jefe boolean := public.is_boss();
  v_trabajador uuid;
  v_moneda public.monedas;
  v_base public.monedas;
  v_tasa public.tasas_cambio;
  v_tasa_valor numeric;
  v_total_cup bigint;
  v_cuenta_moneda uuid;
  v_cuenta_base uuid;
  v_tasa_vigente_id uuid;
  v_estado text := 'confirmada';
  v_motivo text;
  v_saldo bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_rows integer;
begin
  if p_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if p_tipo is null or p_tipo not in ('venta_divisa', 'compra_divisa') then
    raise exception 'TIPO_INVALIDO' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  if v_es_jefe then
    v_trabajador := p_trabajador_id;
    if v_trabajador is not null then
      perform public.rpc_require_trabajador(v_org, v_trabajador);
    end if;
  else
    if p_trabajador_id is not null and p_trabajador_id <> v_actor then
      raise exception 'TRABAJADOR_INVALIDO' using errcode = 'P0001';
    end if;
    v_trabajador := v_actor;
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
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

  select * into v_tasa
  from public.tasas_cambio
  where id = p_tasa_id
    and org_id = v_org
    and moneda_id = p_moneda_id;
  if v_tasa.id is null then
    raise exception 'TASA_INVALIDA' using errcode = 'P0001';
  end if;

  v_tasa_valor := case p_tipo
    when 'venta_divisa' then v_tasa.tasa_venta
    else v_tasa.tasa_compra
  end;

  v_total_cup := round(
    (p_monto::numeric / power(10, v_moneda.decimales))
    * v_tasa_valor
    * power(10, v_base.decimales)
  )::bigint;

  if v_total_cup is null or v_total_cup <= 0 then
    raise exception 'TOTAL_INVALIDO' using errcode = 'P0001';
  end if;

  v_cuenta_moneda := public.rpc_cuenta(v_org, p_moneda_id, v_trabajador);
  v_cuenta_base := public.rpc_cuenta(v_org, v_base.id, v_trabajador);

  -- Serializa el cálculo del saldo con otras operaciones de las mismas cajas.
  perform public.rpc_lock_cuenta(v_cuenta_moneda);
  perform public.rpc_lock_cuenta(v_cuenta_base);

  select t.id into v_tasa_vigente_id
  from public.tasas_cambio t
  where t.org_id = v_org
    and t.moneda_id = p_moneda_id
    and t.vigente_desde <= v_ocurrio
    and (t.vigente_hasta is null or t.vigente_hasta > v_ocurrio)
  order by t.vigente_desde desc
  limit 1;

  if v_tasa_vigente_id is null then
    v_estado := 'revisar';
    v_motivo := 'TASA_NO_VIGENTE';
  elsif v_tasa_vigente_id <> p_tasa_id then
    v_estado := 'revisar';
    v_motivo := 'TASA_DESACTUALIZADA';
  end if;

  -- CORRECCIÓN 0009: sin fondo suficiente la operación se RECHAZA, no se
  -- ejecuta. Antes se marcaba 'revisar' pero igual se insertaban la
  -- operación y los movimientos, dejando saldos NEGATIVOS y creando CUP
  -- de la nada (probado en PGlite: venta de 999.999,99 USD sin fondo dejó
  -- la caja en -999.499,99 USD). La tasa desactualizada y la hora dudosa
  -- siguen marcando 'revisar' como antes, porque ahí el monto sí existe.
  if p_tipo = 'venta_divisa' then
    v_saldo := public.rpc_saldo(v_cuenta_moneda);
    if v_saldo < p_monto then
      raise exception 'SALDO_INSUFICIENTE'
        using errcode = 'P0001',
              detail = jsonb_build_object(
                'saldo', v_saldo,
                'requerido', p_monto,
                'moneda_id', p_moneda_id,
                'puede_solicitar_fondo', true
              )::text;
    end if;
  else
    v_saldo := public.rpc_saldo(v_cuenta_base);
    if v_saldo < v_total_cup then
      raise exception 'SALDO_INSUFICIENTE'
        using errcode = 'P0001',
              detail = jsonb_build_object(
                'saldo', v_saldo,
                'requerido', v_total_cup,
                'moneda_id', v_base.id,
                'puede_solicitar_fondo', true
              )::text;
    end if;
  end if;

  if v_ocurrio > now() + interval '1 day'
     or v_ocurrio < now() - interval '30 days' then
    v_estado := 'revisar';
    v_motivo := concat_ws('; ', v_motivo, 'HORA_DUDOSA');
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    tasa_id, tasa_valor, total_cup, nota, estado, motivo_revision,
    ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, p_tipo, v_trabajador, p_moneda_id, p_monto, 1,
    p_tasa_id, v_tasa_valor, v_total_cup, p_nota, v_estado, v_motivo,
    v_ocurrio, v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  if p_tipo = 'venta_divisa' then
    insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
    values
      (v_org, p_id, v_cuenta_moneda, p_moneda_id, -p_monto),
      (v_org, p_id, v_cuenta_base, v_base.id, v_total_cup);
  else
    insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
    values
      (v_org, p_id, v_cuenta_moneda, p_moneda_id, p_monto),
      (v_org, p_id, v_cuenta_base, v_base.id, -v_total_cup);
  end if;

  perform public.rpc_auditar(
    v_org, v_actor, 'registrar_operacion', 'operaciones', p_id,
    jsonb_build_object(
      'tipo', p_tipo,
      'moneda_id', p_moneda_id,
      'monto', p_monto,
      'estado', v_estado,
      'motivo', v_motivo
    )
  );

  return jsonb_build_object(
    'ok', true,
    'operacion_id', p_id,
    'estado', v_estado,
    'total_cup', v_total_cup,
    'tasa', v_tasa_valor,
    'motivo_revision', v_motivo,
    'duplicada', false
  );
end;
$$;

-- La versión de 4 argumentos de 0006 queda sustituida por esta de 5
-- (con p_resumen opcional). Hay que BORRAR la vieja primero: si quedan
-- las dos, Postgres no sabe cuál elegir al llamarla con 3 argumentos
-- ("function is not unique") y confirmar la entrega falla siempre.
drop function if exists public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid);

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
  v_cuenta uuid;
  v_saldo bigint;
  v_ocurrio timestamptz := coalesce(p_ocurrio_en, now());
  v_conflicto boolean := false;
  v_operacion_estado text := 'confirmada';
  v_motivo_revision text;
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

  if v_orden.estado = 'completada' then
    return jsonb_build_object(
      'ok', true,
      'orden_id', v_orden.id,
      'estado', v_orden.estado,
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

  v_cuenta := public.rpc_cuenta(v_org, v_orden.moneda_id, v_orden.trabajador_id);
  perform public.rpc_lock_cuenta(v_cuenta);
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

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, motivo_revision, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'pago_remesa', v_orden.trabajador_id, v_orden.moneda_id,
    v_orden.monto, -1, 'Orden ' || v_orden.codigo, v_operacion_estado,
    v_motivo_revision, v_ocurrio, v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_cuenta, v_orden.moneda_id, -v_orden.monto);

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
      when v_conflicto then 'Entrega confirmada después de una cancelación; revisar'
      else 'Entrega confirmada'
    end || coalesce(': ' || nullif(trim(p_resumen), ''), '')),
    v_ocurrio
  );

  perform public.rpc_auditar(
    v_org, v_actor, 'confirmar_orden', 'ordenes', p_orden_id,
    jsonb_build_object(
      'operacion_id', p_id,
      'monto', v_orden.monto,
      'conflicto', v_conflicto,
      'motivo_revision', v_motivo_revision,
      'resumen', nullif(trim(coalesce(p_resumen, '')), '')
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_orden_id,
    'estado', 'completada',
    'operacion_id', p_id,
    'operacion_estado', v_operacion_estado,
    'conflicto', v_conflicto,
    'duplicada', false
  );
end;
$$;

revoke all on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid, text) from public, anon;
grant execute on function public.confirmar_entrega_orden(uuid, uuid, timestamptz, uuid, text) to authenticated, service_role;

commit;
