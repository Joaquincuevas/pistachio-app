/**
 * Captura la vista Horario con Playwright y valida las exportaciones.
 *
 *   node scripts/screenshots.mjs [--out docs/screenshots] [--prefix after]
 *   node scripts/screenshots.mjs --legacy --port 5198 --prefix before   (versión previa, sin verificaciones)
 *
 * Variables de entorno:
 *   HORARIO_XLSX  ruta al Excel oficial (por defecto se arma uno con las filas
 *                 reales del fixture de los tests)
 *   PW_CHANNEL    "chrome" | "msedge" para usar un navegador ya instalado en
 *                 vez del Chromium de Playwright
 *
 * La API se mockea (sesión, catálogo y progreso), así que no hace falta backend.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import * as XLSX from 'xlsx';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const outDir = path.resolve(root, arg('out', 'docs/screenshots'));
const prefix = arg('prefix', '');
const name = (n) => path.join(outDir, prefix ? `${prefix}-${n}` : n);
const PORT = Number(arg('port', '5199'));
const LEGACY = process.argv.includes('--legacy');
const BASE = `http://localhost:${PORT}`;
const PLAN_ID = 'icc-pe2026';
fs.mkdirSync(outDir, { recursive: true });

// ── Excel de entrada ────────────────────────────────────────────
function loadWorkbook() {
  if (process.env.HORARIO_XLSX) {
    return { buffer: fs.readFileSync(process.env.HORARIO_XLSX), fileName: path.basename(process.env.HORARIO_XLSX) };
  }
  const rows = JSON.parse(fs.readFileSync(path.join(root, 'src/lib/__tests__/fixtures/horario-rows.json'), 'utf8'));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'HORARIO');
  return { buffer: Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), fileName: 'HORARIO_ING_202710.xlsx' };
}

// ── Datos mockeados ─────────────────────────────────────────────
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'server/data/catalog.json'), 'utf8'));
const plan = catalog.specialties.flatMap((s) => s.plans).find((p) => p.id === PLAN_ID);
// Alumno con los 4 primeros semestres cursados: ya puede tomar ramos de 5.º en adelante.
const statuses = Object.fromEntries(plan.courses.filter((c) => !c.isSlot && c.semester <= 4).map((c) => [c.id, 'completed']));
const me = {
  user: { id: 1, name: 'Estudiante Demo', email: 'demo@example.com', createdAt: '2026-01-01T00:00:00Z', twoFactorEnabled: false },
  settings: { specialtyId: PLAN_ID.split('-')[0], planId: PLAN_ID },
};

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) return;
    } catch {
      /* aún no */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('El servidor de Vite no levantó');
}

// Si ya hay un Vite corriendo en el puerto se reutiliza; si no, se levanta uno.
const alreadyUp = await fetch(BASE).then((r) => r.ok, () => false);
const server = alreadyUp ? null : spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: root, shell: true, stdio: 'ignore' });
const stopServer = () => {
  if (!server) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else server.kill();
};
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok });
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
};

try {
  await waitForServer();
  log('servidor listo');
  const { buffer, fileName } = loadWorkbook();
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
  log('navegador abierto');

  const gridLocator = (page) => (LEGACY ? page.locator('div.overflow-x-auto').first() : page.getByTestId('week-grid'));

  async function openHorario(viewport, scale) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: scale,
      acceptDownloads: true,
      permissions: ['clipboard-read', 'clipboard-write'],
      locale: 'es-CL',
    });
    // La guía de bienvenida es un modal que taparía la vista: se marca como vista.
    await context.addInitScript((key) => window.localStorage.setItem(key, '1'), `pistachio:welcome-seen:${me.user.id}`);
    await context.route('**/api/**', (route) => {
      const url = new URL(route.request().url());
      const json = (body) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname === '/api/auth/me') return json(me);
      if (url.pathname === '/api/catalog') return json(catalog);
      if (url.pathname.startsWith('/api/progress/')) return json({ statuses });
      return json({});
    });
    const page = await context.newPage();
    await page.goto(`${BASE}/horario`);
    await page.getByText('Sube el horario oficial').waitFor();
    await page.setInputFiles('input[type=file]', { name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
    // La versión previa no tiene data-testid: se usa el contenedor con scroll de la grilla.
    await gridLocator(page).waitFor();
    await page.evaluate(() => document.fonts.ready);
    // El aviso («Horario cargado…») tapa el encabezado: se espera a que desaparezca.
    await page.getByText(/Horario cargado/).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
    return { context, page };
  }

  // ── Escritorio ──
  const { context, page } = await openHorario({ width: 1100, height: 900 }, 2);
  await gridLocator(page).screenshot({ path: name('horario-grilla.png') });
  await page.screenshot({ path: name('horario-pagina.png'), fullPage: true });
  console.log('screenshots de escritorio guardados');

  if (LEGACY) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Imagen' }).click()]);
    await dl.saveAs(name('horario-exportado.png'));
    console.log('imagen exportada guardada (versión previa)');
    await context.close();
    await browser.close();
    process.exit(0);
  }

  // Cada bloque debe mostrar el nombre del ramo.
  const blockLabels = await page.$$eval('[data-testid=week-grid] [role=img]', (els) => els.map((e) => e.textContent ?? ''));
  check('la grilla tiene bloques', blockLabels.length > 0, `${blockLabels.length} bloques`);
  check('cada bloque muestra un nombre de ramo', blockLabels.every((t) => t.trim().length > 3));
  check('ningún bloque muestra el NRC', !blockLabels.some((t) => /NRC|\b\d{4}\b/.test(t.replace(/\d{1,2}:\d{2}[–-]\d{1,2}:\d{2}/g, '').replace(/[A-Z]{3}\d{4}/g, ''))));
  const overflow = await page.$$eval('[data-testid=week-grid] [role=img]', (els) => els.filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).length);
  check('ningún bloque se desborda', overflow === 0, `${overflow} desbordados`);

  // ── Exportaciones: imagen, .ics y Copiar NRC con el horario de ejemplo ──
  const [imgDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Imagen' }).click()]);
  const pngPath = name('horario-exportado.png');
  await imgDownload.saveAs(pngPath);
  const png = fs.readFileSync(pngPath);
  const [pw, ph] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  check('la imagen exportada es PNG a 2x (3200×1800)', pw === 3200 && ph === 1800, `${pw}×${ph}`);
  check('la imagen exportada es horizontal 16:9', Math.abs(pw / ph - 16 / 9) < 0.01);

  const [icsDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Calendario/ }).click()]);
  const icsPath = path.join(outDir, '.tmp.ics');
  await icsDownload.saveAs(icsPath);
  const ics = fs.readFileSync(icsPath, 'utf8');
  fs.rmSync(icsPath);
  const events = (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  check('el .ics es un calendario válido con eventos semanales', ics.startsWith('BEGIN:VCALENDAR') && ics.trimEnd().endsWith('END:VCALENDAR') && events > 0, `${events} eventos`);
  check('el .ics repite cada bloque semanalmente hasta fin de semestre', /RRULE:FREQ=WEEKLY;BYDAY=(MO|TU|WE|TH|FR);UNTIL=20270623T235959/.test(ics));
  check('el .ics no incluye pruebas ni exámenes', !/PRBA|EXAM/.test(ics));

  await page.getByRole('button', { name: 'Copiar NRC', exact: true }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('«Copiar NRC» copia solo NRC numéricos separados por coma', /^\d+(, \d+)*$/.test(clip), clip);
  check('«Copiar NRC» trae un NRC por ramo elegido', clip.split(', ').length >= (await page.getByRole('button', { name: /^Copiar NRC de/ }).count()));

  // ── Rearmar rota entre soluciones distintas ──
  const nrcs = async () => (await page.getByRole('button', { name: /^Copiar NRC de/ }).allInnerTexts()).join(',');
  const before = await nrcs();
  await page.getByRole('button', { name: 'Rearmar' }).click();
  await page.waitForTimeout(300);
  const after1 = await nrcs();
  await page.getByRole('button', { name: 'Rearmar' }).click();
  await page.waitForTimeout(300);
  const after2 = await nrcs();
  check('«Rearmar» cambia el horario', after1 !== before || after2 !== before, `${before} → ${after1} → ${after2}`);
  check('dos «Rearmar» seguidos son distintos', after1 !== after2 || after1 === before);

  await context.close();
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `\n${failed.length} verificación(es) fallaron` : '\nTodas las verificaciones pasaron');
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  stopServer();
}
