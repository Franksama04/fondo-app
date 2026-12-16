// Prueba temporal con datos falsos: asignar dinero a un trabajador.
const URLB = process.env.SUPABASE_URL.replace(/\/$/, '');
const ANON = process.env.SUPABASE_ANON_KEY;
const MODO = process.env.MODO || 'crear';
const EMAIL = process.env.JEFE_EMAIL;
const PASS = process.env.JEFE_PASS;
const CODIGO = process.env.CODIGO || '';
const TEL = process.env.TELEFONO || '50002026';
const PIN = process.env.PIN || '2026';
const ev = {};
function assert(c, m) { if (!c) throw new Error('FALLO: ' + m); console.log('OK:', m); }
async function req(path, { method = 'GET', token, body } = {}) {
  const r = await fetch(URLB + path, { method, headers: { apikey: ANON, Authorization: 'Bearer ' + (token || ANON), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  return { status: r.status, data: d };
}
async function rpc(name, params, token) { return req('/rest/v1/rpc/' + name, { method: 'POST', token, body: params }); }
async function signup(email, password) { return req('/auth/v1/signup', { method: 'POST', body: { email, password } }); }
async function signin(email, password) {
  const r = await req('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  assert(r.data && r.data.access_token, 'inicio de sesion ' + email + ' -> ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 200));
  return r.data;
}
async function saldos(token, orgId, monedaId, trabajadorId) {
  const c = await req('/rest/v1/cuentas?select=*&org_id=eq.' + orgId + '&moneda_id=eq.' + monedaId, { token });
  assert(Array.isArray(c.data), 'cuentas legibles: ' + JSON.stringify(c.data).slice(0, 300));
  const mov = await req('/rest/v1/movimientos?select=*&org_id=eq.' + orgId, { token });
  const rows = Array.isArray(mov.data) ? mov.data : [];
  const saldoDe = (cuenta) => {
    if (!cuenta) return null;
    if (cuenta.saldo != null) return Number(cuenta.saldo);
    return rows.filter(m => m.cuenta_id === cuenta.id).reduce((s, m) => s + Number(m.monto ?? m.cantidad ?? 0) * (m.signo ? Number(m.signo) : 1), 0);
  };
  const central = c.data.find(x => !x.perfil_id || /central|caja/i.test(String(x.tipo || '')));
  const trab = c.data.find(x => x.perfil_id === trabajadorId);
  return { central: saldoDe(central), trabajador: saldoDe(trab), cuentas: c.data.map(x => ({ tipo: x.tipo, perfil: !!x.perfil_id, saldo: x.saldo ?? null })), movimientos: rows.length };
}
if (MODO === 'crear') {
  const s = await signup(EMAIL, PASS);
  console.log('signup jefe falso:', s.status, JSON.stringify(s.data).slice(0, 200));
  const ses = s.data && s.data.access_token ? s.data : await signin(EMAIL, PASS);
  const reg = await rpc('registrar_jefe', { p_nombre: 'Fondo Prueba Asignar 20261215' }, ses.access_token);
  console.log('registrar_jefe:', reg.status, JSON.stringify(reg.data).slice(0, 300));
  const per = await req('/rest/v1/perfiles?select=id,org_id,rol,nombre&id=eq.' + ses.user.id, { token: ses.access_token });
  console.log('perfil jefe falso:', JSON.stringify(per.data));
  assert(Array.isArray(per.data) && per.data[0] && per.data[0].org_id, 'fondo falso creado para ' + EMAIL);
  console.log('CREADO org_id=' + per.data[0].org_id + ' email=' + EMAIL);
} else {
  const ses = await signin(EMAIL, PASS);
  const tok = ses.access_token;
  if (CODIGO) { const a = await rpc('canjear_codigo_activacion', { p_codigo: CODIGO }, tok); console.log('activacion:', a.status, JSON.stringify(a.data).slice(0, 200)); }
  const per = await req('/rest/v1/perfiles?select=id,org_id,rol,nombre&id=eq.' + ses.user.id, { token: tok });
  const orgId = per.data[0].org_id; ev.org_id = orgId;
  const mon = await req('/rest/v1/monedas?select=*&org_id=eq.' + orgId, { token: tok });
  console.log('monedas:', JSON.stringify(mon.data).slice(0, 400));
  const moneda = mon.data.find(m => m.codigo === 'USD') || mon.data[0];
  ev.moneda = moneda.codigo;
  let trab = (await req('/rest/v1/perfiles?select=id,nombre,telefono&org_id=eq.' + orgId + '&rol=eq.trabajador', { token: tok })).data[0];
  if (!trab) {
    const inv = await rpc('crear_invitacion', { p_telefono: TEL, p_nombre: 'Trabajador Prueba Asignar' }, tok);
    console.log('crear_invitacion:', inv.status, JSON.stringify(inv.data).slice(0, 200));
    const codigoInv = typeof inv.data === 'string' ? inv.data : (inv.data && (inv.data.codigo || inv.data.code)) || (JSON.stringify(inv.data).match(/[A-Z0-9]{6}/) || [])[0];
    assert(codigoInv, 'codigo de invitacion recibido');
    const can = await rpc('canjear_invitacion', { p_telefono: TEL, p_codigo: codigoInv, p_pin: PIN });
    console.log('canjear_invitacion:', can.status, JSON.stringify(can.data).slice(0, 200));
    const wEmail = 't' + TEL + '@fondo.local';
    const ws = await signup(wEmail, 'Fondo-' + PIN);
    console.log('signup trabajador falso:', ws.status);
    const wses = ws.data && ws.data.access_token ? ws.data : await signin(wEmail, 'Fondo-' + PIN);
    const comp = await rpc('completar_perfil_trabajador', { p_telefono: TEL }, wses.access_token);
    console.log('completar_perfil_trabajador:', comp.status, JSON.stringify(comp.data).slice(0, 200));
    trab = (await req('/rest/v1/perfiles?select=id,nombre,telefono&org_id=eq.' + orgId + '&rol=eq.trabajador', { token: tok })).data[0];
  }
  assert(trab, 'trabajador falso existe'); ev.trabajador = trab.nombre;
  const antes = await saldos(tok, orgId, moneda.id, trab.id); ev.antes = antes; console.log('saldos antes:', JSON.stringify(antes));
  const ap = await rpc('registrar_aporte', { p_id: crypto.randomUUID(), p_moneda_id: moneda.id, p_monto: 10000, p_nota: 'Aporte de prueba falsa' }, tok);
  console.log('aporte 100.00:', ap.status, JSON.stringify(ap.data).slice(0, 200)); assert(ap.status < 300, 'aporte a caja central aceptado');
  const trasAporte = await saldos(tok, orgId, moneda.id, trab.id); ev.tras_aporte = trasAporte; console.log('saldos tras aporte:', JSON.stringify(trasAporte));
  assert(trasAporte.central === (antes.central ?? 0) + 10000, 'caja central subio 100.00 con el aporte');
  // Caja negra: asignar 30.00 desde la app publicada.
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errores = []; page.on('pageerror', e => errores.push(String(e)));
  await page.goto('https://franksama04.github.io/fondo-app/', { waitUntil: 'networkidle', timeout: 60000 });
  const ref = new URL(URLB).hostname.split('.')[0];
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), ['sb-' + ref + '-auth-token', JSON.stringify(ses)]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  let texto = await page.locator('body').innerText();
  console.log('UI inicial:', texto.slice(0, 600).replace(/\n+/g, ' | '));
  const cajaBtn = page.getByText(/Caja y tasas/i).first();
  if (await cajaBtn.count()) { await cajaBtn.click(); await page.waitForTimeout(3000); }
  texto = await page.locator('body').innerText();
  console.log('UI caja:', texto.slice(0, 1200).replace(/\n+/g, ' | '));
  assert(/Asignar dinero a un trabajador/.test(texto), 'seccion Asignar dinero a un trabajador visible');
  assert(!/Solicitar fondo/.test(texto), 'sin Solicitar fondo visible');
  const seccion = page.locator('section, div').filter({ hasText: 'Asignar dinero a un trabajador' }).last();
  const selects = seccion.locator('select');
  await selects.nth(0).selectOption(trab.id);
  await selects.nth(1).selectOption(moneda.id);
  await seccion.locator('input').nth(0).fill('30');
  const inputs = seccion.locator('input');
  if (await inputs.count() > 1) await inputs.nth(1).fill('Asignacion de prueba falsa');
  await seccion.getByRole('button', { name: 'Asignar', exact: true }).click();
  await page.waitForFunction(() => /Listo/.test(document.body.innerText), null, { timeout: 30000 });
  texto = await page.locator('body').innerText();
  const lineaExito = texto.split('\n').find(l => /Listo/.test(l)) || '';
  ev.ui_exito = lineaExito; console.log('UI exito:', lineaExito);
  assert(lineaExito.includes(trab.nombre) && lineaExito.includes(moneda.codigo), 'exito confirma trabajador y moneda');
  const trasAsignar = await saldos(tok, orgId, moneda.id, trab.id); ev.tras_asignar = trasAsignar; console.log('saldos tras asignar 30.00:', JSON.stringify(trasAsignar));
  assert(trasAsignar.central === trasAporte.central - 3000, 'caja central bajo 30.00');
  assert(trasAsignar.trabajador === (trasAporte.trabajador ?? 0) + 3000, 'trabajador subio 30.00');
  // Caja negra: asignar mas de lo que hay debe rechazarse en lenguaje claro.
  await seccion.locator('input').nth(0).fill('999');
  await seccion.getByRole('button', { name: 'Asignar', exact: true }).click();
  await page.waitForFunction(() => /No hay suficiente dinero en la caja central/.test(document.body.innerText), null, { timeout: 30000 });
  texto = await page.locator('body').innerText();
  ev.ui_rechazo = texto.split('\n').find(l => /No hay suficiente/.test(l)) || '';
  console.log('UI rechazo:', ev.ui_rechazo);
  await browser.close();
  const trasRechazo = await saldos(tok, orgId, moneda.id, trab.id); ev.tras_rechazo = trasRechazo;
  assert(trasRechazo.central === trasAsignar.central && trasRechazo.trabajador === trasAsignar.trabajador, 'rechazo sin mover dinero');
  // Caja blanca: el trabajador no puede asignar.
  const wses2 = await signin('t' + TEL + '@fondo.local', 'Fondo-' + PIN);
  const intento = await rpc('asignar_fondo', { p_id: crypto.randomUUID(), p_trabajador_id: trab.id, p_moneda_id: moneda.id, p_monto: 100, p_nota: 'intento trabajador' }, wses2.access_token);
  ev.intento_trabajador = { status: intento.status, data: JSON.stringify(intento.data).slice(0, 200) };
  console.log('intento trabajador:', JSON.stringify(ev.intento_trabajador));
  assert(intento.status >= 400, 'trabajador no puede asignar');
  const final = await saldos(tok, orgId, moneda.id, trab.id); ev.final = final;
  assert(final.central === trasAsignar.central && final.trabajador === trasAsignar.trabajador, 'saldos intactos tras intento del trabajador');
  ev.errores_pagina = errores;
  console.log('EVIDENCIA ' + JSON.stringify(ev));
  console.log('TODAS LAS PRUEBAS PASARON');
}
