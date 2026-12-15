import { chromium } from 'playwright';

const MODO = (process.env.MODO || 'reproducir').trim().toLowerCase();
const APP_URL = (process.env.APP_URL || 'https://franksama04.github.io/fondo-app/').trim();
const JEFE_CORREO = (process.env.JEFE_CORREO || '').trim();
const JEFE_CLAVE = (process.env.JEFE_CLAVE || '').trim();
const TEL = (process.env.TRABAJADOR_TELEFONO || '').trim();
const PIN = (process.env.TRABAJADOR_PIN || '').trim();
const CODIGO = (process.env.CODIGO_INVITACION || '').trim();
let fallos = 0;
const ok = (n, d = '') => console.log('PASS: ' + n + (d ? ' - ' + d : ''));
const mal = (n, d = '') => { fallos++; console.log('FAIL: ' + n + (d ? ' - ' + d : '')); };
const info = (n, d = '') => console.log('INFO: ' + n + (d ? ' - ' + d : ''));
const ERRORES = /No se pudieron cargar|No se pudo cargar|Failed to fetch|Failed to load|NetworkError/i;
const PANTALLAS_JEFE = ['Operaciones', 'Órdenes', 'Caja y tasas', 'Trabajadores', 'Arqueos', 'Sincronización'];
const PANTALLAS_TRAB = ['Operaciones', 'Órdenes', 'Arqueos', 'Sincronización'];

async function texto(page) { return page.locator('body').innerText().catch(() => ''); }
async function boton(page, nombre) {
  const b = page.getByRole('button', { name: nombre }).first();
  await b.scrollIntoViewIfNeeded();
  await b.click({ timeout: 10000 });
}
async function volver(page) {
  const b = page.getByRole('button', { name: /Volver/ }).first();
  if (await b.isVisible().catch(() => false)) { await b.click(); await page.waitForTimeout(800); }
}
async function visitar(page, pantallas, fase) {
  let errores = 0;
  for (const nombre of pantallas) {
    try {
      await boton(page, new RegExp(nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      await page.waitForTimeout(1800);
      const t = await texto(page);
      const err = t.match(ERRORES);
      if (err) { errores++; mal(fase + ' ' + nombre, 'error de carga: ' + err[0]); }
      else ok(fase + ' ' + nombre, 'cargo sin error de carga');
    } catch (e) { errores++; mal(fase + ' ' + nombre, String(e.message || e).slice(0, 160)); }
    await volver(page);
  }
  return errores;
}
async function entrarJefe(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1200);
  if (await page.getByPlaceholder('Correo').isVisible().catch(() => false)) {
    await page.getByPlaceholder('Correo').fill(JEFE_CORREO);
    await page.getByPlaceholder('Clave').fill(JEFE_CLAVE);
    await boton(page, /^Entrar$/);
  }
  await page.getByRole('button', { name: /Operaciones/ }).first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);
}
async function entrarTrabajador(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1200);
  await boton(page, /Soy trabajador/);
  await page.waitForTimeout(600);
  await page.getByPlaceholder(/Teléfono|Telefono/).fill(TEL);
  await page.getByPlaceholder(/PIN/).first().fill(PIN);
  await boton(page, /^Entrar$/);
  await page.waitForTimeout(2500);
  if (!(await page.getByRole('button', { name: /Operaciones/ }).first().isVisible().catch(() => false))) {
    const primera = page.getByRole('button', { name: /Primera vez/ }).first();
    if (await primera.isVisible().catch(() => false)) {
      await primera.click();
      await page.waitForTimeout(600);
      await page.getByPlaceholder(/Teléfono|Telefono/).fill(TEL);
      await page.getByPlaceholder(/Código de invitación|Codigo de invitacion/).fill(CODIGO);
      await page.getByPlaceholder(/Crea tu PIN/).fill(PIN);
      await page.getByPlaceholder(/Repite el PIN/).fill(PIN);
      await boton(page, /Registrarme/);
    }
  }
  await page.getByRole('button', { name: /Operaciones/ }).first().waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);
}
async function recargarSinConexion(ctx, page, quien) {
  await ctx.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => info(quien + ' recarga sin conexion', String(e.message || e).slice(0, 120)));
  await page.waitForTimeout(3000);
  const t = await texto(page);
  const enLogin = /Entrar como jefe|Soy trabajador/.test(t) && !/Operaciones/.test(t);
  if (enLogin) mal(quien + ' sesion sin conexion', 'salio al login');
  else ok(quien + ' sesion sin conexion', 'sigue dentro tras recargar');
  if (/Sin conexi/i.test(t)) ok(quien + ' aviso sin conexion', 'visible');
  else mal(quien + ' aviso sin conexion', 'no se ve aviso');
  const err = t.match(ERRORES);
  if (err) mal(quien + ' inicio sin conexion', 'error: ' + err[0]);
  return enLogin;
}
async function crearOrden(page, beneficiario, monto) {
  await boton(page, /Órdenes/);
  await page.waitForTimeout(1800);
  const sel = page.getByLabel(/Trabajador/).first();
  const valores = await sel.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  if (!valores.length) throw new Error('sin trabajadores para asignar');
  await sel.selectOption(valores[0]);
  await page.getByLabel(/Beneficiario/).fill(beneficiario);
  await page.getByLabel(/Dirección|Direccion/).fill('Calle Prueba 1');
  await page.getByLabel(/Monto a entregar/).fill(String(monto));
  await boton(page, /Crear orden/);
  await page.waitForTimeout(2000);
  await volver(page);
}

const browser = await chromium.launch();
try {
  if (!JEFE_CORREO || !JEFE_CLAVE) throw new Error('faltan JEFE_CORREO/JEFE_CLAVE');
  const ctxJefe = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const jefe = await ctxJefe.newPage();
  await entrarJefe(jefe);
  ok('jefe entra con conexion');
  await visitar(jefe, PANTALLAS_JEFE, 'jefe con conexion');

  if (MODO === 'reproducir') {
    const enLogin = await recargarSinConexion(ctxJefe, jefe, 'jefe');
    let errores = enLogin ? 1 : 0;
    if (!enLogin) errores += await visitar(jefe, PANTALLAS_JEFE, 'jefe sin conexion');
    console.log(errores > 0 ? 'RESULTADO: REPRODUCIDO (' + errores + ' fallos sin conexion)' : 'RESULTADO: NO REPRODUCIDO');
  } else {
    await crearOrden(jefe, 'Beneficiario Prueba Offline', 1000);
    ok('jefe crea orden con conexion');

    const ctxTrab = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const trab = await ctxTrab.newPage();
    await entrarTrabajador(trab);
    ok('trabajador entra con conexion');
    await visitar(trab, PANTALLAS_TRAB, 'trabajador con conexion');

    await recargarSinConexion(ctxTrab, trab, 'trabajador');
    await visitar(trab, PANTALLAS_TRAB, 'trabajador sin conexion');
    await boton(trab, /Órdenes/);
    await trab.waitForTimeout(1800);
    const confirmar = trab.getByRole('button', { name: /Confirmar entrega|Confirmar|Entregar/ }).first();
    if (await confirmar.isVisible().catch(() => false)) {
      await confirmar.click();
      await trab.waitForTimeout(1500);
      ok('trabajador confirma orden sin conexion');
    } else mal('trabajador confirma orden sin conexion', 'no hay boton de confirmar');
    await trab.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await trab.waitForTimeout(600);
    try {
      const montos = trab.getByLabel(/Monto/);
      await montos.last().fill('5000');
      await trab.getByRole('button', { name: /Solicitar/ }).last().click();
      await trab.waitForTimeout(1500);
      ok('trabajador solicita fondo sin conexion');
    } catch (e) { mal('trabajador solicita fondo sin conexion', String(e.message || e).slice(0, 160)); }
    await volver(trab);
    await boton(trab, /Arqueos/);
    await trab.waitForTimeout(1500);
    try {
      await trab.getByLabel(/Contado/).fill('0');
      await boton(trab, /Guardar arqueo/);
      await trab.waitForTimeout(1500);
      ok('trabajador hace arqueo sin conexion');
    } catch (e) { mal('trabajador hace arqueo sin conexion', String(e.message || e).slice(0, 160)); }
    await volver(trab);

    await recargarSinConexion(ctxJefe, jefe, 'jefe');
    await visitar(jefe, PANTALLAS_JEFE, 'jefe sin conexion');
    await boton(jefe, /Operaciones/);
    await jefe.waitForTimeout(1800);
    try {
      await jefe.getByLabel(/Moneda/).first().selectOption('USD');
      await jefe.getByLabel(/Monto en USD/).fill('10');
      await boton(jefe, /Registrar compra/);
      await jefe.waitForTimeout(2000);
      const t = await texto(jefe);
      if (/pendiente|guardad|sin conexi/i.test(t)) ok('jefe compra sin conexion', 'queda pendiente visible');
      else mal('jefe compra sin conexion', 'no se ve pendiente');
    } catch (e) { mal('jefe compra sin conexion', String(e.message || e).slice(0, 160)); }
    await volver(jefe);
    try {
      await crearOrden(jefe, 'Beneficiario Offline Encolado', 500);
      ok('jefe crea orden sin conexion');
    } catch (e) { mal('jefe crea orden sin conexion', String(e.message || e).slice(0, 160)); }

    await ctxTrab.setOffline(false);
    await ctxJefe.setOffline(false);
    await jefe.waitForTimeout(10000);
    await jefe.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await jefe.waitForTimeout(3000);
    const inicio = await texto(jefe);
    info('saldos jefe tras sincronizar', inicio.replace(/\s+/g, ' ').slice(0, 300));
    if (/97[.\s]?200/.test(inicio)) ok('saldo CUP cuadra', '100000 - 10x280 = 97200');
    else mal('saldo CUP cuadra', 'no se ve 97200');
    if (/1[.\s]?010/.test(inicio)) ok('saldo USD cuadra', '1000 + 10 = 1010');
    else mal('saldo USD cuadra', 'no se ve 1010');
    await boton(jefe, /Órdenes/);
    await jefe.waitForTimeout(2500);
    await jefe.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await jefe.waitForTimeout(800);
    const ordenes = await texto(jefe);
    const veces = (ordenes.match(/Beneficiario Offline Encolado/g) || []).length;
    if (veces === 1) ok('orden offline sincroniza una sola vez');
    else mal('orden offline sincroniza una sola vez', 'aparece ' + veces + ' veces');
    if (/Beneficiario Prueba Offline/.test(ordenes) && /Entregada/.test(ordenes)) ok('orden confirmada offline aparece entregada');
    else mal('orden confirmada offline aparece entregada', 'no se ve entregada');
    if (/[Ss]olicitud/.test(ordenes)) ok('solicitud offline llega al jefe');
    else mal('solicitud offline llega al jefe', 'no se ve solicitud');
  }
} catch (e) {
  mal('ejecucion', String(e.message || e).slice(0, 300));
} finally {
  await browser.close();
}
console.log('FALLOS TOTALES: ' + fallos);
if (MODO !== 'reproducir' && fallos > 0) process.exit(1);
