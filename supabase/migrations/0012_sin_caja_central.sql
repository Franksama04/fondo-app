-- FONDO — Migración 0012: modelo sin caja central (decisión del cliente,
-- 2026-12-15 noche).
--
-- 1) asignar_fondo: el jefe asigna dinero DIRECTO a la caja del trabajador,
--    sin debitar ninguna caja central (el dinero viene de fuera de la app).
--    Ya no existe SALDO_CENTRAL_INSUFICIENTE en esta ruta. Se mantienen:
--    solo jefe activado (rpc_require_boss), trabajador de su fondo, moneda
--    válida, monto > 0 e idempotencia por p_id. Queda en el libro como
--    operación 'asignacion_fondo' con un solo movimiento (+ al trabajador)
--    y su fila de auditoría.
-- 2) desasignar_fondo (nueva): el jefe recoge dinero de la caja del
--    trabajador; es el cierre manual que sustituye a los arqueos. No puede
--    desasignar más de lo que el trabajador tiene en esa moneda
--    (SALDO_TRABAJADOR_INSUFICIENTE, sin mover nada). Operación
--    'devolucion_fondo' signo -1, un solo movimiento (- al trabajador),
--    auditoría e idempotencia por p_id.
-- 3) crear_orden: solo el NOMBRE del beneficiario es obligatorio;
--    teléfono y dirección pasan a opcionales (columnas sin NOT NULL,
--    vacío se guarda como null). Nota ya era opcional.
-- 4) registrar_operacion: el jefe ya no puede registrar compra/venta
--    (SOLO_TRABAJADOR). Las operaciones son del trabajador en su caja.
-- 5) registrar_aporte / registrar_retiro / registrar_arqueo dejan de estar
--    disponibles para usuarios de la app (revoke a authenticated): no hay
--    caja central ni cierres de caja. NO se borra ninguna tabla ni dato
--    histórico; las cuentas centrales y arqueos viejos quedan en la base
--    como historial, simplemente la app ya no los expone.
-- resolver_solicitud_fondo no cambia: aprueba llamando a asignar_fondo,
-- así que la aprobación también asigna directo sin caja central.
-- Ejecutar después de 0011, una sola vez, en Supabase -> SQL Editor,
-- pegando este archivo completo sin editarlo a mano.

begin;

alter table public.ordenes
  alter column beneficiario_telefono drop not null,
  alter column beneficiario_direccion drop not null;

create or replace function public.asignar_fondo(
  p_id uuid,
  p_trabajador_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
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
  v_moneda public.monedas;
  v_destino uuid;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);
  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  -- Sin caja central: el dinero viene de fuera de la app y entra directo
  -- en la caja del trabajador. No se debita ninguna cuenta del jefe.
  v_destino := public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);
  perform public.rpc_lock_cuenta(v_destino);

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'asignacion_fondo', p_trabajador_id, p_moneda_id, p_monto, 1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_destino, p_moneda_id, p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'asignar_fondo', 'operaciones', p_id,
    jsonb_build_object('trabajador_id', p_trabajador_id, 'moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

create or replace function public.desasignar_fondo(
  p_id uuid,
  p_trabajador_id uuid,
  p_moneda_id uuid,
  p_monto bigint,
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
  v_moneda public.monedas;
  v_origen uuid;
  v_saldo bigint;
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);
  select * into v_moneda from public.rpc_moneda(v_org, p_moneda_id);
  if v_moneda.id is null then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.operaciones where id = p_id) then
    if exists (select 1 from public.operaciones where id = p_id and org_id = v_org) then
      return public.rpc_resultado_operacion(p_id, v_org);
    end if;
    raise exception 'ID_YA_USADO' using errcode = 'P0001';
  end if;

  -- Cierre manual: el jefe recoge dinero de la caja del trabajador.
  -- No se acredita a ninguna caja central (ya no existe en el modelo).
  v_origen := public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);
  perform public.rpc_lock_cuenta(v_origen);

  v_saldo := public.rpc_saldo(v_origen);

  if v_saldo < p_monto then
    raise exception 'SALDO_TRABAJADOR_INSUFICIENTE' using errcode = 'P0001';
  end if;

  insert into public.operaciones (
    id, org_id, tipo, trabajador_id, moneda_id, monto, signo,
    nota, estado, ocurrio_en, creada_por, device_id
  ) values (
    p_id, v_org, 'devolucion_fondo', p_trabajador_id, p_moneda_id, p_monto, -1,
    p_nota, 'confirmada', coalesce(p_ocurrio_en, now()), v_actor, p_device_id
  )
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return public.rpc_resultado_operacion(p_id, v_org);
  end if;

  insert into public.movimientos (org_id, operacion_id, cuenta_id, moneda_id, monto)
  values (v_org, p_id, v_origen, p_moneda_id, -p_monto);

  perform public.rpc_auditar(
    v_org, v_actor, 'desasignar_fondo', 'operaciones', p_id,
    jsonb_build_object('trabajador_id', p_trabajador_id, 'moneda_id', p_moneda_id, 'monto', p_monto)
  );

  return jsonb_build_object('ok', true, 'operacion_id', p_id, 'duplicada', false);
end;
$$;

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
  v_rows integer;
begin
  perform public.rpc_require_boss();

  if p_id is null or p_trabajador_id is null or p_moneda_id is null then
    raise exception 'DATOS_INCOMPLETOS' using errcode = 'P0001';
  end if;
  if p_monto is null or p_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = 'P0001';
  end if;
  -- Solo el nombre del beneficiario es obligatorio. Teléfono, dirección
  -- y nota son opcionales (p. ej. un cliente fijo ya conocido).
  if p_beneficiario_nombre is null or trim(p_beneficiario_nombre) = '' then
    raise exception 'BENEFICIARIO_INCOMPLETO' using errcode = 'P0001';
  end if;

  perform public.rpc_require_trabajador(v_org, p_trabajador_id);

  if not exists (
    select 1
    from public.monedas m
    where m.id = p_moneda_id
      and m.org_id = v_org
      and m.activa
  ) then
    raise exception 'MONEDA_NO_EXISTE' using errcode = 'P0001';
  end if;

  perform public.rpc_cuenta(v_org, p_moneda_id, p_trabajador_id);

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
    moneda_id, monto, nota, estado, ocurrio_en, device_id
  ) values (
    p_id, v_org, v_codigo, v_actor, p_trabajador_id,
    trim(p_beneficiario_nombre), nullif(trim(coalesce(p_beneficiario_telefono, '')), ''), nullif(trim(coalesce(p_beneficiario_direccion, '')), ''),
    p_moneda_id, p_monto, p_nota, 'pendiente', v_ocurrio, p_device_id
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
      'trabajador_id', p_trabajador_id,
      'moneda_id', p_moneda_id,
      'monto', p_monto
    )
  );

  return jsonb_build_object(
    'ok', true,
    'orden_id', p_id,
    'codigo', v_codigo,
    'estado', 'pendiente',
    'duplicada', false
  );
end;
$$;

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
    -- El jefe no hace operaciones: solo asigna/desasigna dinero, pone
    -- tasas y manda órdenes. Las operaciones son del trabajador.
    raise exception 'SOLO_TRABAJADOR' using errcode = 'P0001';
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

revoke all on function public.asignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.desasignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid) from public, anon;
revoke all on function public.registrar_operacion(uuid, text, uuid, bigint, uuid, text, timestamptz, uuid, uuid) from public, anon;

grant execute on function public.asignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.desasignar_fondo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.crear_orden(uuid, uuid, text, text, text, uuid, bigint, text, timestamptz, uuid) to authenticated, service_role;
grant execute on function public.registrar_operacion(uuid, text, uuid, bigint, uuid, text, timestamptz, uuid, uuid) to authenticated, service_role;

-- Sin caja central ni arqueos: estas RPC ya no se ofrecen a la app.
revoke execute on function public.registrar_aporte(uuid, uuid, bigint, text, timestamptz, uuid) from authenticated;
revoke execute on function public.registrar_retiro(uuid, uuid, bigint, text, timestamptz, uuid) from authenticated;
revoke execute on function public.registrar_arqueo(uuid, uuid, uuid, bigint, text, timestamptz, uuid) from authenticated;

commit;

notify pgrst, 'reload schema';
