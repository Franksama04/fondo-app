-- FONDO — RPC Fase 2, parte 3: compra/venta y anulación
-- Ejecutar después de 0003_rpc_monedas_tasas.sql.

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

  if p_tipo = 'venta_divisa' then
    v_saldo := public.rpc_saldo(v_cuenta_moneda);
    if v_saldo < p_monto then
      v_estado := 'revisar';
      v_motivo := concat_ws('; ', v_motivo, 'SALDO_INSUFICIENTE');
    end if;
  else
    v_saldo := public.rpc_saldo(v_cuenta_base);
    if v_saldo < v_total_cup then
      v_estado := 'revisar';
      v_motivo := concat_ws('; ', v_motivo, 'SALDO_INSUFICIENTE');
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

create or replace function public.anular_operacion(
  p_id uuid,
  p_operacion_original_id uuid,
  p_motivo text,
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
  v_original public.operaciones;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_operacion_original_id is null then
    raise exception 'ID_REQUERIDO' using errcode = 'P0001';
  end if;
  if p_motivo is null or trim(p_motivo) = '' then
    raise exception 'MOTIVO_REQUERIDO' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;
  if exists (select 1 from public.operaciones where id = p_id) then
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  select * into v_original
  from public.operaciones
  where id = p_operacion_original_id and org_id = v_org;

  if v_original.id is null then
    raise exception 'OPERACION_NO_EXISTE' using errcode = 'P0001';
  end if;
  if v_original.tipo = 'anulacion' then
    raise exception 'NO_SE_ANULA_UNA_ANULACION' using errcode = 'P0001';
  end if;
  if v_original.tipo = 'pago_remesa' then
    raise exception 'ANULACION_DE_ORDEN_NO_IMPLEMENTADA' using errcode = 'P0001';
  end if;
  if v_original.estado = 'anulada' or exists (
    select 1 from public.operaciones
    where operacion_original_id = p_operacion_original_id
  ) then
    raise exception 'YA_ANULADA' using errcode = 'P0001';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    tasa_id, tasa_valor, total_cup, nota, estado,
    ocurrio_en, creada_por, device_id, operacion_original_id
  ) values (
    p_id, v_org, 'anulacion', v_original.trabajador_id, v_original.moneda_id,
    v_original.monto, -v_original.signo, v_original.tasa_id, v_original.tasa_valor,
    v_original.total_cup, p_motivo, 'confirmada',
    coalesce(p_ocurrio_en, now()), v_actor, p_device_id, p_operacion_original_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  select v_org, p_id, m.cuenta_id, m.moneda_id, -m.monto
  from public.movimientos m
  where m.operacion_id = p_operacion_original_id;

  update public.operaciones
  set estado = 'anulada',
      anulada_en = now(),
      anulada_por = v_actor,
      motivo_anulacion = p_motivo
  where id = p_operacion_original_id;

  perform public.rpc_auditar(
    v_org, v_actor, 'anular_operacion', 'operaciones', p_id,
    jsonb_build_object('original_id', p_operacion_original_id, 'motivo', p_motivo)
  );

  return jsonb_build_object(
    'ok', true,
    'operacion_id', p_id,
    'original_id', p_operacion_original_id,
    'duplicada', false
  );
end;
$$;

revoke all on function public.registrar_operacion(uuid, text, uuid, bigint, uuid, text, timestamptz, uuid, uuid) from public, anon;
revoke all on function public.anular_operacion(uuid, uuid, text, timestamptz, uuid) from public, anon;

grant execute on function public.registrar_operacion(uuid, text, uuid, bigint, uuid, text, timestamptz, uuid, uuid) to authenticated, service_role;
grant execute on function public.anular_operacion(uuid, uuid, text, timestamptz, uuid) to authenticated, service_role;

commit;
