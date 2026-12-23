import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

const API = 'http://127.0.0.1:3100/api/v1';
const MASTER_TOKEN = 'test:e2e-master:master@x.com:Master';
let userSeq = 0;

// Cada test arranca sin grupos: master y admins ven todos los de la base.
test.beforeEach(async ({ request }) => {
  await request.post('http://127.0.0.1:3100/e2e/reset');
});

async function apiLogin(page: Page, idToken: string): Promise<string> {
  const res = await page.request.post(`${API}/auth/google`, { data: { idToken } });
  return (await res.json()).token;
}

/** Google se reemplaza por el verificador de test: nunca existe en el build de producción. */
async function login(page: Page, name: string, role: 'master' | 'admin' | 'reader' = 'admin'): Promise<string> {
  const sub = `${name}-${Date.now()}-${++userSeq}`;
  const email = `${sub}@x.com`.toLowerCase();
  if (role === 'admin') {
    const master = await apiLogin(page, MASTER_TOKEN);
    await page.request.post(`${API}/admin/admins`, { headers: { authorization: `Bearer ${master}` }, data: { email } });
  }
  const token = await apiLogin(page, role === 'master' ? MASTER_TOKEN : `test:${sub}:${email}:${name}`);
  await page.addInitScript(t => localStorage.setItem('pc_token', t), token);
  return token;
}

/** `exclude`: selector de lo que se deja afuera, p. ej. una capa decorativa que se desvanece (su contraste cambia con la opacidad). */
async function checkPage(page: Page, where: string, exclude?: string) {
  await page.waitForLoadState('networkidle');
  const axe = new AxeBuilder({ page });
  if (exclude) axe.exclude(exclude);
  const { violations } = await axe.analyze();
  expect(violations.filter(v => ['serious', 'critical'].includes(v.impact ?? '')).map(v => `${where}: ${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow, `${where}: scroll horizontal`).toBe(false);
}

async function createGroup(page: Page, name = 'Los viernes'): Promise<string> {
  await page.goto('/');
  await page.getByLabel('Nombre del grupo').fill(name);
  await page.getByRole('button', { name: 'Crear grupo' }).click();
  const code = await page.getByTestId('invite-code').innerText();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Ranking', exact: true })).toBeVisible();
  return code;
}

async function addPlayer(page: Page, name: string) {
  await page.getByRole('button', { name: '+ Agregar', exact: true }).click();
  await page.getByLabel('Nombre').fill(name);
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

const nav = (page: Page, label: string) => page.getByRole('link', { name: label }).locator('visible=true').first().click();

test('partida completa: grupo, compras, cierre con diferencia, pagos y stats', async ({ page, browser }) => {
  await login(page, 'Seba');
  const code = await createGroup(page);

  await nav(page, 'Jugadores');
  await expect(page.getByRole('heading', { name: 'Jugadores', exact: true })).toBeVisible();
  await addPlayer(page, 'Ana');
  await addPlayer(page, 'Beto');

  await nav(page, 'Temporadas');
  await page.getByRole('link', { name: 'Ver partidas' }).click();
  await page.getByRole('button', { name: '+ Nueva partida' }).click();
  await page.getByLabel('Compra inicial por jugador').fill('100,50');
  await page.getByRole('button', { name: 'Todos' }).click();
  await expect(page.getByText('Pozo inicial:')).toContainText('$201');
  await page.getByRole('button', { name: 'Crear partida' }).click();
  await expect(page.getByTestId('pot')).toHaveText('$201');

  // Recompra de Ana.
  const ana = page.getByTestId('player-Ana');
  await ana.getByRole('button', { name: '+ Compra' }).click();
  await page.getByLabel('¿Cuánto compra en fichas?').fill('50');
  await page.getByRole('button', { name: 'Registrar' }).click();
  await expect(page.getByTestId('pot')).toHaveText('$251');

  // Un segundo miembro ve la misma mesa.
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await login(page2, 'Ana', 'reader');
  await page2.goto('/');
  await page2.getByLabel('Código de invitación').fill(code);
  await page2.getByRole('button', { name: 'Unirme' }).click();
  await page2.getByRole('button', { name: 'Soy Ana' }).click();
  await expect(page2.getByRole('heading', { name: 'Ranking', exact: true })).toBeVisible();
  await page2.goto(page.url());
  await expect(page2.getByTestId('pot')).toHaveText('$251');
  await expect(page2.getByRole('button', { name: '+ Compra' })).toHaveCount(0);
  await context2.close();

  // Resultados con faltante de 21.
  await ana.getByRole('button', { name: 'Resultado final' }).click();
  await page.getByLabel('¿Con cuánto terminó?').fill('180');
  await page.getByRole('button', { name: 'Guardar' }).click();
  const beto = page.getByTestId('player-Beto');
  await beto.getByRole('button', { name: 'Resultado final' }).click();
  await page.getByLabel('¿Con cuánto terminó?').fill('50');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('diff')).toHaveText('Faltan $21');

  await page.getByRole('button', { name: 'Cerrar partida' }).click();
  const closing = page.getByRole('dialog');
  await expect(closing).toContainText('El pozo no cuadra: faltan $21');
  // Saldo final por defecto: saldo previo (0) + resultado de la partida.
  await expect(closing.getByLabel('Saldo de Ana')).toHaveValue('29,5');
  await expect(closing.getByLabel('Saldo de Beto')).toHaveValue('-50,5');
  await closing.getByRole('button', { name: 'Cerrar partida' }).click();

  // Saldos: Ana +29,50, Beto -50,50.
  await expect(page.getByRole('heading', { name: 'Saldos de la partida' })).toBeVisible();
  // Partida cerrada: sin edición.
  await page.getByRole('link', { name: '← Partida' }).click();
  await expect(page.getByText('✓ Partida cerrada')).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Compra' })).toHaveCount(0);

  await page.goto('/debts');
  await expect(page.getByTestId('balance-Ana')).toContainText('+$29,5');
  await expect(page.getByTestId('balance-Beto')).toContainText('$-50,5');
  await page.getByRole('button', { name: '+ Registrar pago' }).click();
  const pending = page.getByRole('dialog');
  await pending.getByLabel('Monto').fill('10');
  await pending.getByLabel('Nota (opcional)').fill('efectivo');
  await pending.getByRole('button', { name: 'Registrar pago' }).click();
  await expect(page.getByText('efectivo')).toBeVisible();
  await expect(page.getByTestId('balance-Ana')).toContainText('+$19,5');
  // Sin monto, paga lo máximo posible y deja en cero al acreedor.
  await page.getByRole('button', { name: '+ Registrar pago' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Pagar $19,5' }).click();
  await expect(page.getByTestId('balance-Ana')).toHaveCount(0);
  await expect(page.getByTestId('payment-item')).toHaveCount(2);

  // Ranking y stats.
  await nav(page, 'Ranking');
  await expect(page.getByTestId('share-ranking')).toBeVisible();
  await page.getByRole('link', { name: /Ana/ }).first().click();
  await expect(page.getByTestId('hero-balance')).toHaveText('+$29,5');
  await expect(page.getByText('Compras y rachas')).toBeVisible();
  await expect(page.getByTestId('share-stats')).toBeVisible();
  await expect(page.getByText('Debe pagar')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Deudas', exact: true })).toHaveCount(0);
});

const backup = (extra: object = {}) => ({
  exportedAt: '2026-01-01T00:00:00.000Z',
  appVersion: '1.1.0',
  data: {
    poker_players: [
      { id: 'p1', name: 'Ana', createdAt: '2025-01-01T00:00:00.000Z' },
      { id: 'p2', name: 'Beto', createdAt: '2025-01-01T00:00:00.000Z' },
    ],
    poker_seasons: [{ id: 't1', name: 'Importada', createdAt: '2025-01-01T00:00:00.000Z', closedAt: null, status: 'active' }],
    poker_sessions: [
      {
        id: 's1', name: 'Noche uno', createdAt: '2025-02-01T22:00:00.000Z', closedAt: '2025-02-02T02:00:00.000Z', status: 'closed', seasonId: 't1',
        participants: [
          { playerId: 'p1', name: 'Ana', finalAmount: 150, buys: [{ amount: 100, timestamp: '2025-02-01T22:00:00.000Z' }] },
          { playerId: 'p3', name: 'Fantasma', finalAmount: 50, buys: [{ amount: 100, timestamp: '2025-02-01T22:00:00.000Z' }] },
        ],
      },
      {
        id: 's2', name: 'Noche dos', createdAt: '2025-03-01T22:00:00.000Z', closedAt: '2025-03-02T02:00:00.000Z', status: 'closed', seasonId: 't1',
        participants: [
          { playerId: 'p1', name: 'Ana', finalAmount: 40, buys: [{ amount: 100, timestamp: '2025-03-01T22:00:00.000Z' }] },
          { playerId: 'p2', name: 'Beto', finalAmount: 160, buys: [{ amount: 100, timestamp: '2025-03-01T22:00:00.000Z' }] },
        ],
      },
    ],
    poker_debts: [
      { id: 'd1', fromPlayer: { id: 'p2', name: 'Beto' }, toPlayer: { id: 'p1', name: 'Ana' }, sessionId: 'neteado', sessionName: 'Vieja A', originalAmount: 50, pendingAmount: 50, status: 'pending', payments: [], createdAt: '2025-01-01T00:00:00.000Z', isConsolidated: true },
      { id: 'd2', fromPlayer: { id: 'p2', name: 'Beto' }, toPlayer: { id: 'p1', name: 'Ana' }, sessionId: 'neteado', sessionName: 'Vieja B', originalAmount: 30, pendingAmount: 30, status: 'pending', payments: [], createdAt: '2025-01-01T00:00:00.000Z', isConsolidated: true },
    ],
    ...extra,
  },
});

async function importBackup(page: Page) {
  await nav(page, 'Config');
  await page.getByTestId('backup-file').setInputFiles({
    name: 'PokerControl.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup())),
  });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('3 jugadores (1 reconstruidos como archivados)');
  await dialog.getByRole('button', { name: 'Reemplazar todo' }).click();
  await expect(page.getByText('Backup importado.')).toBeVisible();
}

/** Cierra una partida por API: Ana +80, Beto -80. Los saldos arrancan en cero tras importar un backup. */
async function seedBalances(page: Page) {
  const token = await page.evaluate(() => localStorage.getItem('pc_token'));
  const headers = { authorization: `Bearer ${token}` };
  const [group] = await (await page.request.get(`${API}/groups`, { headers })).json();
  const base = `${API}/groups/${group.id}`;
  const [season] = await (await page.request.get(`${base}/seasons`, { headers })).json();
  const players: { id: string; name: string }[] = await (await page.request.get(`${base}/players`, { headers })).json();
  const id = (name: string) => players.find(p => p.name === name)!.id;
  let n = 0;
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`${base}${path}`, { headers: { ...headers, 'idempotency-key': `seed-${Date.now()}-${++n}` }, data });
    expect(res.ok(), path).toBe(true);
    return res.json();
  };
  const session = await post(`/seasons/${season.id}/sessions`, { playerIds: [id('Ana'), id('Beto')], initialBuyIn: 100 });
  for (const [name, finalAmount] of [['Ana', 180], ['Beto', 20]] as const) {
    const res = await page.request.patch(`${base}/sessions/${session.id}/participants/${id(name)}`, { headers, data: { finalAmount } });
    expect(res.ok()).toBe(true);
  }
  await post(`/sessions/${session.id}/close`, {});
}

/** Beto le paga 30 a Ana por API (queda en el libro de saldos). */
async function seedPayment(page: Page) {
  const token = await page.evaluate(() => localStorage.getItem('pc_token'));
  const headers = { authorization: `Bearer ${token}` };
  const [group] = await (await page.request.get(`${API}/groups`, { headers })).json();
  const base = `${API}/groups/${group.id}`;
  const players: { id: string; name: string }[] = await (await page.request.get(`${base}/players`, { headers })).json();
  const id = (name: string) => players.find(p => p.name === name)!.id;
  const res = await page.request.post(`${base}/payments`, {
    headers: { ...headers, 'idempotency-key': `seed-pay-${Date.now()}` },
    data: { fromPlayerId: id('Beto'), toPlayerId: id('Ana'), amount: 30, note: 'transferencia' },
  });
  expect(res.ok()).toBe(true);
}

test('evolución de saldos: todos en la temporada y vista individual', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await importBackup(page);
  await seedBalances(page);
  await seedBalances(page);
  await seedPayment(page);

  // Desde «Saldos» y desde «Ranking».
  await nav(page, 'Saldos');
  await page.getByTestId('evolution-from-balances').click();
  await expect(page.getByRole('heading', { name: 'Evolución de saldos' })).toBeVisible();
  await nav(page, 'Ranking');
  await expect(page.getByTestId('evolution-link')).toBeVisible();
  await page.getByTestId('evolution-link').click();
  await expect(page.getByRole('heading', { name: 'Evolución de saldos' })).toBeVisible();
  await expect(page.getByTestId('share-evolution')).toBeVisible();
  await expect(page.getByTestId('evolution-chart')).toBeVisible();
  await expect(page.getByTestId('evolution-legend')).toContainText('Ana');
  // Por defecto es el saldo pendiente: partidas + pagos, igual que la pantalla Saldos (Ana +160 − 30 pagados).
  await expect(page.getByTestId('evolution-mode')).toHaveValue('pending');
  await expect(page.getByTestId('evolution-legend')).toContainText('+$130');
  await expect(page.getByTestId('evolution-legend')).toContainText('$-130');
  await checkPage(page, 'evolución de saldos: todos');
  // Solo resultados de partidas: no cuenta el pago.
  await page.getByTestId('evolution-mode').selectOption('results');
  await expect(page.getByTestId('evolution-legend')).toContainText('+$150');
  await expect(page.getByTestId('evolution-legend')).toContainText('$-100');
  await page.getByTestId('evolution-mode').selectOption('pending');
  await expect(page.getByTestId('evolution-legend')).toContainText('+$130');

  // El gráfico arranca comprimido al ancho disponible (sin scroll) y se acerca para ver el detalle.
  const chart = page.getByTestId('evolution-chart');
  await expect(chart).toHaveAttribute('data-zoomed', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByTestId('evolution-chart-reset')).toBeDisabled();
  await page.getByRole('button', { name: 'Acercar' }).click();
  await expect(chart).toHaveAttribute('data-zoomed', 'true');
  await expect(page.getByRole('slider', { name: 'Desplazar la zona acercada' })).toBeVisible();
  await checkPage(page, 'evolución de saldos: acercado');
  await page.getByTestId('evolution-chart-reset').click();
  await expect(chart).toHaveAttribute('data-zoomed', 'false');
  // Arrastrar sobre la zona que interesa también acerca.
  const box = (await chart.locator('svg').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.45, box.y + 80);
  await expect(page.getByTestId('evolution-chart-readout')).toContainText('Ana');
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + 80, { steps: 6 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute('data-zoomed', 'true');
  await page.getByTestId('evolution-chart-reset').click();

  // Promedio y variación de todos.
  await page.getByTestId('evolution-view').selectOption('avg');
  await expect(page.getByTestId('evolution-avg')).toContainText('Ana');
  await expect(page.getByTestId('evolution-avg')).toContainText('±$');
  await expect(page.getByTestId('range-chart')).toBeVisible();
  await checkPage(page, 'evolución de saldos: promedio y variación');
  // Compartir con gráfico: genera la imagen y la entrega (acá se captura lo que se comparte).
  await page.evaluate(() => {
    (window as unknown as { shared: unknown[] }).shared = [];
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      value: async (d: { files?: File[]; text?: string }) => { (window as unknown as { shared: unknown[] }).shared.push({ type: d.files?.[0]?.type, size: d.files?.[0]?.size, text: d.text }); },
      configurable: true,
    });
  });
  await page.getByTestId('share-evolution-image').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: { type: string; size: number; text: string }[] }).shared.length)).toBe(1);
  const shared = await page.evaluate(() => (window as unknown as { shared: { type: string; size: number; text: string }[] }).shared[0]);
  expect(shared.type).toBe('image/png');
  expect(shared.size).toBeGreaterThan(2000);
  expect(shared.text).toContain('Saldo pendiente');
  expect(shared.text).not.toContain('ariación');
  // Con zoom en el gráfico, la imagen que se comparte es la de la zona acercada.
  await page.getByTestId('evolution-view').selectOption('balance');
  await page.getByRole('button', { name: 'Acercar' }).click();
  await expect(page.getByTestId('evolution-chart')).toHaveAttribute('data-zoomed', 'true');
  await page.getByTestId('share-evolution-image').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared.length)).toBe(2);
  await page.getByTestId('evolution-view').selectOption('avg');
  await page.getByTestId('evolution-view').selectOption('balance');
  await page.getByTestId('evolution-view').selectOption('balance');

  // Selección múltiple: con dos jugadores se comparan; con uno, vista individual.
  await page.getByTestId('evolution-chip-Ana').click();
  await page.getByTestId('evolution-chip-Beto').click();
  await expect(page.getByTestId('evolution-chip-Ana')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('evolution-chip-Beto')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: /comparación/ })).toBeVisible();
  await expect(page.getByTestId('evolution-chart')).toBeVisible();
  await expect(page.getByTestId('evolution-chip-all')).toHaveAttribute('aria-pressed', 'false');
  await checkPage(page, 'evolución de saldos: comparación');

  // Vista individual: saldo final, gráfico y detalle partida por partida.
  await page.getByTestId('evolution-chip-Beto').click();
  await expect(page.getByTestId('evolution-final')).toHaveText('+$130');
  // Dos partidas, el pago y las dos partidas importadas no están en el libro: 3 cambios.
  await expect(page.getByTestId('evolution-table').locator('tbody tr')).toHaveCount(3);
  await expect(page.getByTestId('evolution-table')).toContainText('Pago: Beto → Ana');
  await expect(page.getByTestId('evolution-avg-one')).toContainText('Variación');
  await expect(page.getByTestId('share-evolution')).toBeVisible();
  await checkPage(page, 'evolución de saldos: individual');
  await page.getByTestId('evolution-chip-all').click();
  await expect(page.getByTestId('evolution-chart')).toBeVisible();

  // Y desde las estadísticas del jugador.
  await page.goto('/ranking');
  await page.getByRole('link', { name: /Ana/ }).first().click();
  await page.getByTestId('player-evolution-link').click();
  await expect(page.getByTestId('evolution-final')).toBeVisible();

  // Temporada nueva sin partidas: muestra el saldo con el que arrancó (trasladado de la anterior).
  const token = await page.evaluate(() => localStorage.getItem('pc_token'));
  const headers = { authorization: `Bearer ${token}` };
  const [group] = await (await page.request.get(`${API}/groups`, { headers })).json();
  const created = await page.request.post(`${API}/groups/${group.id}/seasons`, { headers: { ...headers, 'idempotency-key': `seed-season-${Date.now()}` }, data: { name: 'Verano' } });
  expect(created.ok()).toBe(true);
  const verano = await created.json();
  await page.goto(`/evolution?seasonId=${verano.id}`);
  await expect(page.getByTestId('evolution-opening-note')).toBeVisible();
  await expect(page.getByTestId('evolution-legend')).toContainText('+$130');
  await expect(page.getByTestId('evolution-legend')).toContainText('$-130');
  await page.getByTestId('evolution-chip-Ana').click();
  await expect(page.getByTestId('evolution-final')).toHaveText('+$130');
  await expect(page.getByTestId('evolution-table')).toContainText('Saldo inicial');
  await checkPage(page, 'evolución de saldos: temporada nueva');
});

test('importar backup, ver saldos y registrar pagos', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await importBackup(page);

  await nav(page, 'Temporadas');
  await expect(page.getByRole('heading', { name: 'Importada' })).toBeVisible();

  // Tras importar los saldos arrancan en cero.
  await nav(page, 'Saldos');
  await expect(page.getByText('Todos en cero')).toBeVisible();

  await seedBalances(page);
  await page.reload();
  await expect(page.getByTestId('balance-Ana')).toContainText('+$80');
  await expect(page.getByTestId('balance-Beto')).toContainText('$-80');
  // El primero de la lista es el que más tiene para cobrar.
  await expect(page.locator('[data-testid^="balance-"]').first()).toHaveAttribute('data-testid', 'balance-Ana');

  await page.getByTestId('balance-Beto').getByRole('button', { name: '+ Registrar pago' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Monto').fill('30');
  await dialog.getByLabel('Nota (opcional)').fill('transferencia');
  await dialog.getByRole('button', { name: 'Registrar pago' }).click();
  await expect(page.getByTestId('balance-Beto')).toContainText('$-50');
  await expect(page.getByTestId('payment-item')).toContainText('transferencia');

  // Actualizar saldos: Beto pagó 20 por fuera.
  await page.getByRole('button', { name: 'Actualizar saldos' }).click();
  await page.getByLabel('Saldo de Beto').fill('-30');
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('balance-Beto')).toContainText('$-30');
  await page.getByRole('button', { name: 'Actualizar saldos' }).click();
  await page.getByLabel('Saldo de Beto').fill('-50');
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByTestId('balance-Beto')).toContainText('$-50');

  // Deshacer el pago devuelve los saldos.
  await page.getByRole('button', { name: 'Eliminar pago de Beto' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.getByTestId('balance-Beto')).toContainText('$-80');
  await expect(page.getByTestId('payment-item')).toHaveCount(0);
});

test('el ranking es la vista inicial y arranca en la temporada activa', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await importBackup(page);
  const scope = page.getByLabel('Alcance');
  const selected = scope.locator('option:checked');

  await page.goto('/');
  await expect(page).toHaveURL(/\/ranking$/);
  await expect(page.getByRole('heading', { name: 'Los viernes' })).toBeVisible();
  await expect(selected).toHaveText('Importada');
  await expect(page.locator('.podium')).toContainText('+$60');

  // El histórico se mantiene al recargar; el menú vuelve a la temporada activa.
  await scope.selectOption({ label: 'Histórico' });
  await expect(page).toHaveURL(/seasonId=all$/);
  await page.reload();
  await expect(selected).toHaveText('Histórico');
  await nav(page, 'Ranking');
  await expect(selected).toHaveText('Importada');

  // Sin temporada activa muestra el histórico.
  await nav(page, 'Temporadas');
  await page.getByRole('button', { name: 'Cerrar Importada' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(page.getByText('Cerrada')).toBeVisible();
  await nav(page, 'Ranking');
  await expect(selected).toHaveText('Histórico');
});

test('invitación: compartir el link y unirse desde él', async ({ page, browser }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      value: async ({ text }: { text: string }) => { (window as unknown as { shared: string }).shared = text; },
    });
  });
  await login(page, 'Seba');
  const code = await createGroup(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Compartir por WhatsApp' }).click();
  const shared = await page.evaluate(() => (window as unknown as { shared: string }).shared);
  expect(shared).toContain('Los viernes');
  const link = shared.split('\n')[1];
  expect(link).toMatch(new RegExp(`/join/${code}$`));

  // Sin sesión pide el login sin perder el link.
  const anonymous = await browser.newContext();
  const visitor = await anonymous.newPage();
  await visitor.goto(link);
  await expect(visitor.getByText('Iniciá sesión para unirte al grupo.')).toBeVisible();
  await expect(visitor).toHaveURL(new RegExp(`/join/${code}$`));
  await anonymous.close();

  // Con sesión se une con un clic.
  const context2 = await browser.newContext();
  const reader = await context2.newPage();
  await login(reader, 'Caro', 'reader');
  await reader.goto(link);
  await expect(reader.getByTestId('join-code')).toHaveText(code);
  await checkPage(reader, 'invitación');
  await reader.getByRole('button', { name: 'Unirme al grupo' }).click();
  await expect(reader.getByRole('heading', { name: '¿Quién sos en Los viernes?' })).toBeVisible();

  // Volver a abrirlo no falla: avisa y entra.
  await reader.goto(link);
  await reader.getByRole('button', { name: 'Unirme al grupo' }).click();
  await expect(reader.getByRole('alert')).toContainText('Ya sos miembro');
  await expect(reader.getByRole('heading', { name: '¿Quién sos en Los viernes?' })).toBeVisible();

  // Un código que ya no existe se informa y no saca de la pantalla.
  await reader.goto('/join/NOEXISTE');
  await reader.getByRole('button', { name: 'Unirme al grupo' }).click();
  await expect(reader.getByRole('alert')).toContainText('no es válido');
  await expect(reader.getByTestId('join-code')).toBeVisible();
  await context2.close();
});

test('jugadores: archivar con historial, restaurar y renombrar', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await importBackup(page);
  await nav(page, 'Jugadores');
  await page.getByRole('button', { name: 'Ver archivados (1)' }).click();
  await expect(page.getByText('Fantasma')).toBeVisible();

  await page.getByRole('button', { name: 'Eliminar a Beto' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.getByText('Beto tenía historial: quedó archivado.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ocultar archivados (2)' })).toBeVisible();

  await page.getByRole('button', { name: 'Renombrar a Ana' }).click();
  await page.getByLabel('Nombre').fill('Anita');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Anita')).toBeVisible();
});

test('varios grupos: el selector aísla los datos', async ({ page, isMobile }) => {
  await login(page, 'Seba');
  await createGroup(page, 'Grupo A');
  await nav(page, 'Jugadores');
  await addPlayer(page, 'SoloEnA');

  await nav(page, 'Config');
  await page.getByRole('button', { name: 'Crear o unirme a otro grupo' }).click();
  await page.getByLabel('Nombre del grupo').fill('Grupo B');
  await page.getByRole('button', { name: 'Crear grupo' }).click();
  await page.getByRole('button', { name: 'Continuar' }).click();

  await nav(page, 'Jugadores');
  await expect(page.getByText('No hay jugadores')).toBeVisible();

  if (isMobile) {
    await nav(page, 'Config');
    await page.getByLabel('Grupo activo').selectOption({ label: 'Grupo A' });
    await nav(page, 'Jugadores');
  } else {
    await page.getByTestId('group-switcher').selectOption({ label: 'Grupo A' });
  }
  await expect(page.getByRole('link', { name: 'Estadísticas de SoloEnA' })).toBeVisible();
});

test('errores: partida ajena, ruta inexistente y sesión inválida', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await page.goto('/sessions/no-existe');
  await expect(page.getByText('Partida no encontrada')).toBeVisible();
  await page.goto('/cualquier-cosa');
  await expect(page.getByText('Página no encontrada')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('pc_token', 'invalido'));
  await page.addInitScript(() => localStorage.setItem('pc_token', 'invalido'));
  await page.goto('/seasons');
  await expect(page.getByText('Compras, resultados y deudas')).toBeVisible();
});

test('roles: master, solo lectura con nick, promoción y archivados', async ({ page, browser }) => {
  await login(page, 'Master', 'master');
  const code = await createGroup(page);
  await importBackup(page);
  await seedBalances(page);

  // Un archivado sale del ranking y sigue en la partida pasada.
  await nav(page, 'Ranking');
  await expect(page.locator('.podium')).toBeVisible();
  await expect(page.getByText('Fantasma')).toHaveCount(0);
  await nav(page, 'Temporadas');
  await page.getByRole('link', { name: 'Ver partidas' }).click();
  await page.getByRole('link', { name: /Noche uno/ }).click();
  await expect(page.getByTestId('player-Fantasma')).toBeVisible();

  // Solo lectura: necesita invitación y elegir su nick.
  const context2 = await browser.newContext();
  const reader = await context2.newPage();
  await login(reader, 'Caro', 'reader');
  await reader.goto('/');
  await expect(reader.getByLabel('Nombre del grupo')).toHaveCount(0);
  await reader.getByLabel('Código de invitación').fill(code);
  await reader.getByRole('button', { name: 'Unirme' }).click();
  await expect(reader.getByRole('heading', { name: '¿Quién sos en Los viernes?' })).toBeVisible();
  await expect(reader.getByRole('button', { name: 'Soy Fantasma' })).toHaveCount(0);
  await checkPage(reader, 'nick');
  await reader.getByLabel('Tu nick').fill('ana');
  await reader.getByRole('button', { name: 'Crear mi jugador' }).click();
  await expect(reader.getByRole('alert')).toContainText('Ya existe un jugador');
  await reader.getByLabel('Tu nick').fill('Caro');
  await reader.getByRole('button', { name: 'Crear mi jugador' }).click();

  // Ve datos, sin ningún control de edición.
  await expect(reader.getByRole('heading', { name: 'Ranking', exact: true })).toBeVisible();
  await nav(reader, 'Temporadas');
  await expect(reader.getByRole('heading', { name: 'Temporadas' })).toBeVisible();
  await expect(reader.getByRole('button', { name: '+ Nueva temporada' })).toHaveCount(0);
  await nav(reader, 'Jugadores');
  await expect(reader.getByText('Caro', { exact: true })).toBeVisible();
  await expect(reader.getByRole('button', { name: '+ Agregar' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: 'Eliminar a Ana' })).toHaveCount(0);
  await nav(reader, 'Saldos');
  await expect(reader.getByTestId('balance-Beto')).toBeVisible();
  await expect(reader.getByRole('button', { name: '+ Registrar pago' })).toHaveCount(0);
  await nav(reader, 'Config');
  await expect(reader.getByRole('heading', { name: 'Miembros (2)' })).toBeVisible();
  await expect(reader.getByTestId('settings-invite')).toHaveCount(0);
  await expect(reader.getByRole('heading', { name: 'Backup' })).toHaveCount(0);
  await expect(reader.getByTestId('admins-card')).toHaveCount(0);
  await checkPage(reader, 'configuración de solo lectura');

  // El master lo promueve, y nombra por email a alguien que todavía no ingresó.
  await nav(page, 'Config');
  const admins = page.getByTestId('admins-card');
  await admins.getByLabel('Email de Google').fill('Nuevo@x.com');
  await admins.getByRole('button', { name: 'Nombrar admin' }).click();
  await expect(admins.getByText('nuevo@x.com')).toBeVisible();
  await expect(admins.getByText('Pendiente')).toBeVisible();
  await admins.getByRole('button', { name: 'Hacer admin a Caro' }).click();
  await expect(admins.getByRole('button', { name: 'Hacer admin a Caro' })).toHaveCount(0);
  await reader.goto('/seasons');
  await expect(reader.getByRole('button', { name: '+ Nueva temporada' })).toBeVisible();
  await context2.close();

  const token = await apiLogin(page, 'test:nuevo:nuevo@x.com:Nuevo');
  const me = await page.request.get(`${API}/me`, { headers: { authorization: `Bearer ${token}` } });
  expect((await me.json()).user.role).toBe('admin');
});

test('reconocimiento de cartas: solo administradores; una imagen se lee y se dibuja', async ({ page, browser }) => {
  await login(page, 'Master', 'master');
  const code = await createGroup(page);

  // Un lector no ve el enlace ni la pantalla.
  const context2 = await browser.newContext();
  const reader = await context2.newPage();
  await login(reader, 'Caro', 'reader');
  await reader.goto('/');
  await reader.getByLabel('Código de invitación').fill(code);
  await reader.getByRole('button', { name: 'Unirme' }).click();
  await reader.getByLabel('Tu nick').fill('Caro');
  await reader.getByRole('button', { name: 'Crear mi jugador' }).click();
  await expect(reader.getByRole('heading', { name: 'Ranking', exact: true })).toBeVisible();
  await reader.goto('/settings');
  await expect(reader.getByRole('link', { name: 'Abrir prueba' })).toHaveCount(0);
  await reader.goto('/admin/vision');
  await expect(reader.getByText('Solo para administradores')).toBeVisible();
  await context2.close();

  // El administrador llega desde Ajustes, sube la imagen y ve las dos cartas dibujadas.
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Abrir prueba' }).click();
  await expect(page.getByTestId('vision-model')).toHaveText('Modelo listo', { timeout: 30_000 });
  await checkPage(page, 'prueba de reconocimiento');
  await page.getByTestId('vision-file').setInputFiles('e2e/fixtures/cards.png');
  const cards = page.getByTestId('vision-cards').getByRole('img');
  await expect(cards).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId('vision-cards').getByRole('img', { name: 'rey de picas' })).toBeVisible();
  await expect(page.getByTestId('vision-cards').getByRole('img', { name: '10 de diamantes' })).toBeVisible();
  await expect(page.getByTestId('vision-stats')).toContainText('2 carta(s) detectada(s)');
  await checkPage(page, 'prueba de reconocimiento con resultado');
});

test('anular una partida cerrada la deja marcada, corrige los saldos y se puede reactivar', async ({ page }) => {
  await login(page, 'Master', 'master');
  await createGroup(page);
  await importBackup(page);
  await seedBalances(page);
  await page.goto('/seasons');
  await page.getByRole('link', { name: 'Ver partidas' }).click();
  await page.getByRole('link', { name: /Noche dos/ }).click();
  await expect(page.getByTestId('pot')).toBeVisible();
  // Anular una partida cerrada la deja marcada y reversible.
  await page.getByRole('button', { name: 'Anular partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Anular', exact: true }).click();
  await expect(page.getByText('Partida anulada', { exact: true })).toBeVisible();
  await checkPage(page, 'partida anulada');
  await page.locator('main').getByRole('link', { name: /Saldos$/ }).click();
  await expect(page.getByText('Partida anulada: estos resultados no se suman a los saldos.')).toBeVisible();
  await page.getByRole('link', { name: '← Partida' }).click();
  await page.getByRole('button', { name: 'Reactivar partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reactivar', exact: true }).click();
  await expect(page.getByText('✓ Partida cerrada')).toBeVisible();
});

test('accesibilidad y responsive en cada vista, en ambos temas', async ({ page }) => {
  // Recorre todas las vistas en dos temas: crece con cada pantalla nueva.
  test.setTimeout(90_000);
  await login(page, 'Master', 'master');
  await createGroup(page);
  await importBackup(page);
  await seedBalances(page);

  const seasons = await page.request.get(`${API}/groups`, {
    headers: { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('pc_token'))}` },
  });
  expect(seasons.ok()).toBe(true);

  const check = (where: string) => checkPage(page, where);

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/seasons');
    await check('temporadas');
    await page.getByRole('link', { name: 'Ver partidas' }).click();
    await expect(page.getByRole('heading', { name: 'Importada' })).toBeVisible();
    await check('partidas');
    await page.getByRole('link', { name: /Noche dos/ }).click();
    await expect(page.getByTestId('pot')).toBeVisible();
    await check('partida');
    await page.locator('main').getByRole('link', { name: /Saldos$/ }).click();
    await expect(page.getByRole('heading', { name: 'Saldos de la partida' })).toBeVisible();
    await check('saldos de partida');
    // Una partida cargada a mano no tiene manos de la mesa online.
    await page.getByRole('link', { name: '← Partida' }).click();
    await page.locator('main').getByRole('link', { name: /Análisis$/ }).click();
    await expect(page.getByText('Esta partida no tiene manos registradas')).toBeVisible();
    await check('análisis sin manos');
    await page.goto('/players');
    await expect(page.getByText('Ana')).toBeVisible();
    await check('jugadores');
    await page.getByRole('link', { name: 'Estadísticas de Ana' }).click();
    await expect(page.getByTestId('hero-balance')).toBeVisible();
    await expect(page.getByRole('img', { name: /Balance por partida/ })).toBeVisible();
    await check('stats');
    await page.goto('/ranking');
    await expect(page.locator('.podium')).toBeVisible();
    await check('ranking');
    await page.goto('/debts');
    await expect(page.getByTestId('balance-Beto')).toBeVisible();
    await check('saldos');
    await page.goto('/settings');
    await expect(page.getByTestId('settings-invite')).toBeVisible();
    await check('configuración');
  }
});

/** Cuenta las veces que suena el aviso de mano nueva (ignora el "calentamiento" en silencio). */
const countHandSounds = (p: Page) => p.addInitScript(() => {
  const w = window as unknown as { __handSounds: number };
  w.__handSounds = 0;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!this.muted && this.src.includes('hand-start')) w.__handSounds++;
    return Promise.resolve();
  };
});

/** Efectos de sonido pedidos hasta ahora en esa página (el motor los anota en desarrollo). */
const sfxLog = (p: Page) => p.evaluate(() => ((window as unknown as { __sfx?: string[] }).__sfx ?? []).slice());

test('mesa online: sala de espera, iniciar, jugar una mano y cerrar', async ({ page, browser, isMobile }) => {
  await countHandSounds(page);
  await login(page, 'Seba');
  const code = await createGroup(page);
  await nav(page, 'Mesa');
  // Un administrador entra a la mesa sin jugador; si quiere jugar, elige su nick.
  await page.getByText('Quiero jugar yo también').click();
  await page.getByLabel('Tu nick').fill('Seba');
  await page.getByRole('button', { name: 'Crear mi jugador' }).click();
  await expect(page.getByRole('heading', { name: 'Mesa', exact: true })).toBeVisible();
  await expect(page.getByText('Todavía no hay nadie sentado.').or(page.getByText('Seba (vos)'))).toBeVisible();
  await expect(page.getByRole('button', { name: /Iniciar partida/ })).toBeDisabled();

  // Un miembro de solo lectura también se sienta.
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await login(page2, 'Nico', 'reader');
  await page2.goto('/');
  await page2.getByLabel('Código de invitación').fill(code);
  await page2.getByRole('button', { name: 'Unirme' }).click();
  await page2.getByLabel('Tu nick').fill('Nico');
  await page2.getByRole('button', { name: 'Crear mi jugador' }).click();
  await nav(page2, 'Mesa');
  await expect(page2.getByText('Nico (vos)')).toBeVisible();

  await expect(page.getByText('Nico', { exact: true }).first()).toBeVisible({ timeout: 10000 });
  await checkPage(page, 'mesa: sala de espera');
  const start = page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ });
  await expect(start).toBeEnabled();
  await start.click();
  // Opción de la mesa: al terminar la mano se ven las cartas de todos.
  await page.getByRole('switch', { name: /Mostrar todas las cartas al terminar la mano/ }).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  // Los dos ven la mano; solo cada uno ve sus cartas.
  await expect(page.getByTestId('felt')).toBeVisible();
  await expect(page.getByTestId('pot')).toHaveText('Pozo $30');
  // Al empezar la mano suena el aviso, una sola vez (la primera siempre suena), y se mezcla y se reparte en los dos.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __handSounds: number }).__handSounds)).toBe(1);
  for (const p of [page, page2]) {
    await expect.poll(() => sfxLog(p)).toEqual(expect.arrayContaining(['shuffle', 'deal']));
  }
  // Cada jugador muestra sus recompras y su neto: al empezar, 0 recompras y $0.
  await expect(page.getByTestId('seat-score').first()).toContainText('↻0 · $0');
  // Cuenta regresiva del turno y conexión en vivo.
  await expect(page.getByTestId('turn-timer')).toContainText(/\d:\d\d/);
  // Ciegas de la mano y cuándo suben (por defecto se duplican cada 15 minutos).
  await expect(page.getByTestId('blinds')).toContainText('Ciegas $10/$20');
  await expect(page.getByTestId('blinds-note')).toContainText(/Suben a \$20\/\$40 en 1[45]:\d\d/);
  await expect(page.getByRole('img', { name: 'En vivo' })).toBeVisible({ timeout: 10000 });
  // Mazo de 4 colores por defecto: tréboles verdes y diamantes azules, para no confundirlos con picas y corazones.
  await expect(page.locator('.table-layout')).toHaveClass(/deck-four/);
  // Tus cartas van en tu asiento, sobre el paño.
  await expect(page.getByTestId('felt').getByTestId('my-hand').getByRole('img')).toHaveCount(2);
  // En el celular la mesa reemplaza al menú de abajo; se vuelve con la flecha.
  if (isMobile) {
    await expect(page.getByRole('navigation', { name: 'Principal móvil' })).toBeHidden();
    await expect(page.getByRole('link', { name: 'Volver al menú' })).toBeVisible();
  }
  await expect(page2.getByTestId('my-hand').getByRole('img')).toHaveCount(2, { timeout: 10000 });
  await expect(page.getByRole('img', { name: 'Carta oculta' })).toHaveCount(0);
  await checkPage(page, 'mesa: partida');
  await checkPage(page2, 'mesa: partida (lector)');

  // Quien tiene el turno se retira: la mano termina y el otro cobra.
  const actor = (await page.getByRole('button', { name: 'Retirarme' }).count()) > 0 ? page : page2;
  const other = actor === page ? page2 : page;
  // Quien piensa se ve agrandado para los demás; en su propia pantalla no.
  const thinking = actor === page ? 'Seba' : 'Nico';
  await expect(other.getByTestId(`seat-${thinking}`)).toHaveClass(/pseat-thinking/);
  await expect(actor.getByTestId(`seat-${thinking}`)).not.toHaveClass(/pseat-thinking/);
  await actor.getByRole('button', { name: 'Retirarme' }).click();
  await expect(actor.getByTestId('last-action')).toContainText('te retiraste');
  // El polling con el socket en vivo es de 15 s: ver el cambio antes prueba que llegó por WebSocket.
  await expect(other.getByTestId('last-action')).toContainText('se retiró', { timeout: 5000 });
  await expect(page.getByRole('status').filter({ hasText: 'ganó' }).or(page.getByRole('status').filter({ hasText: 'ganaste' }))).toBeVisible({ timeout: 10000 });
  // Con todas las cartas a la vista, también se ven las de la mesa que faltaban (atenuadas: no se jugaron).
  await expect(page.getByTestId('felt').locator('.board .pcard')).toHaveCount(5);
  await expect(page.getByTestId('felt').locator('.board .pcard-dim')).toHaveCount(5);
  await checkPage(page, 'mesa: fin de mano');
  // El retiro suena en los dos, y al mostrarse todas las cartas suena el volteo.
  for (const p of [page, page2]) {
    await expect.poll(() => sfxLog(p)).toEqual(expect.arrayContaining(['fold', 'show']));
  }
  // Con la opción activa nadie tiene que mostrar nada: ya están a la vista las cartas de los dos.
  await expect(page.getByRole('button', { name: /^Mostrar cartas/ })).toHaveCount(0);
  await expect(actor.getByRole('img', { name: 'Carta oculta' })).toHaveCount(0);
  await expect(other.getByRole('img', { name: 'Carta oculta' })).toHaveCount(0);

  // Cierre: se genera la partida con su deuda.
  await page.getByRole('button', { name: 'Cerrar partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar partida' }).click();
  await expect(page.getByRole('link', { name: 'Ver resultados y saldos' })).toBeVisible();
  await page.getByRole('link', { name: 'Ver resultados y saldos' }).click();
  await expect(page.getByText('✓ Partida cerrada')).toBeVisible();

  // Análisis de la partida: con la mano jugada ya hay indicadores, manos y "qué hubiese pasado".
  await page.locator('main').getByRole('link', { name: /Análisis$/ }).click();
  await expect(page.getByRole('heading', { name: /^Análisis · / })).toBeVisible();
  await expect(page.getByText('jugadas en la partida')).toBeVisible();
  await checkPage(page, 'análisis: resumen');
  await page.getByRole('button', { name: 'Jugadores', exact: true }).click();
  await expect(page.getByText('Entra al pozo por voluntad propia')).toBeVisible();
  await checkPage(page, 'análisis: jugadores');
  await page.getByRole('button', { name: 'Manos', exact: true }).click();
  await page.getByText('Mano #1').click();
  await expect(page.getByRole('img', { name: /de (corazones|picas|diamantes|tréboles)/ }).first()).toBeVisible();
  await checkPage(page, 'análisis: manos');
  await page.getByRole('button', { name: 'Qué hubiese pasado' }).click();
  await expect(page.getByText('Y si no te retirabas')).toBeVisible();
  await expect(page.getByText('No hubo all-in con showdown en esta partida.')).toBeVisible();
  await checkPage(page, 'análisis: qué hubiese pasado');
  await context2.close();
});

/** Dos jugadores sentados a la mesa online: Seba (administrador, inicia y reparte) primero y Nico (lector) después. */
async function twoSeated(page: Page, browser: Browser) {
  await login(page, 'Seba');
  const code = await createGroup(page);
  await nav(page, 'Mesa');
  await page.getByText('Quiero jugar yo también').click();
  await page.getByLabel('Tu nick').fill('Seba');
  await page.getByRole('button', { name: 'Crear mi jugador' }).click();
  await expect(page.getByText('Seba (vos)')).toBeVisible();
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await login(page2, 'Nico', 'reader');
  await page2.goto('/');
  await page2.getByLabel('Código de invitación').fill(code);
  await page2.getByRole('button', { name: 'Unirme' }).click();
  await page2.getByLabel('Tu nick').fill('Nico');
  await page2.getByRole('button', { name: 'Crear mi jugador' }).click();
  await nav(page2, 'Mesa');
  await expect(page2.getByText('Nico (vos)')).toBeVisible();
  await expect(page.getByText('Nico', { exact: true }).first()).toBeVisible({ timeout: 10000 });
  return { page2, context2 };
}

/** Las fichas de cada uno sentado en el paño (en pesos enteros). */
const bjStacks = async (p: Page) => (await p.locator('.pseat-stack').allInnerTexts()).map(t => Number(t.replace('−', '-').replace(/[^\d-]/g, '')));
/** Si la mano sigue en juego (no fue blackjack natural), el que juega se planta. */
async function bjStand(p: Page) {
  await expect(p.getByTestId('bj-stand').or(p.getByTestId('bj-result'))).toBeVisible({ timeout: 15000 });
  if (await p.getByTestId('bj-stand').isVisible()) await p.getByTestId('bj-stand').click();
  await expect(p.getByTestId('bj-result')).toBeVisible({ timeout: 15000 });
}

test('blackjack contra todos: apostar, jugar la mano, rotar el turno y cerrar', async ({ page, browser }) => {
  test.setTimeout(90000);
  const { page2, context2 } = await twoSeated(page, browser);
  await page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ }).click();
  await page.getByTestId('game-blackjack').click();
  await expect(page.getByLabel('Apuesta mínima')).toBeVisible();
  await expect(page.getByLabel('Apuesta máxima')).toBeVisible();
  // El blackjack no tiene compra inicial: no se pide la entrada.
  await expect(page.getByLabel('Entrada por jugador')).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  // Los dos ven la mesa de blackjack; apuesta el primero (Seba), el otro espera.
  for (const p of [page, page2]) await expect(p.getByTestId('bj')).toBeVisible({ timeout: 15000 });
  await expect(page2.getByText('Seba está eligiendo su apuesta…')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Tu apuesta' })).toBeVisible();
  await checkPage(page, 'blackjack: apuesta');
  // No hay compra inicial y el tope es la apuesta máxima de la mesa (100 por defecto), no el saldo de nadie.
  await page.getByRole('textbox', { name: /^Tu apuesta/ }).fill('600');
  await page.getByTestId('bj-bet-button').click();
  await expect(page.getByRole('alert').filter({ hasText: 'entre $10 y $100' })).toBeVisible();
  await page.getByRole('textbox', { name: /^Tu apuesta/ }).fill('50');
  await page.getByTestId('bj-bet-button').click();
  await expect(page.getByTestId('bj-bet')).toContainText('$50', { timeout: 10000 });
  await expect(page2.getByTestId('bj-bet')).toContainText('$50');
  // El otro ve la mano de Seba en su casillero, pero la carta tapada del croupier sigue tapada hasta que termina.
  await expect(page2.getByTestId('bj-box-Seba').locator('.pcard')).toHaveCount(2);
  // Junto a las cartas de quien juega se ve lo que suman (los dos valores si hay un as), en su pantalla y en la de los demás.
  await expect(page.getByTestId('hand-total')).toHaveText(/^(\d+( o \d+)?|Blackjack · 21)$/);
  await expect(page2.getByTestId('hand-total')).toHaveText(/^(\d+( o \d+)?|Blackjack · 21)$/);
  await bjStand(page);
  await expect(page2.getByTestId('bj-result')).toBeVisible({ timeout: 10000 });
  await expect(page2.getByTestId('bj-dealer').getByRole('img', { name: 'Carta oculta' })).toHaveCount(0);
  // Análisis mínimo de la partida.
  await page.getByTestId('bj-stats').locator('summary').click();
  await expect(page.getByTestId('bj-stats')).toContainText('Manos jugadas');
  await checkPage(page, 'blackjack: resultado');
  await checkPage(page2, 'blackjack: resultado (lector)');
  // Los saldos arrancan en 0 y suman 0: lo que gana uno lo pierde el otro.
  expect((await bjStacks(page)).reduce((a, b) => a + b, 0)).toBe(0);

  // Reparte Seba (quien inició): le toca a Nico.
  await page.getByTestId('bj-next').click();
  await expect(page2.getByRole('group', { name: 'Tu apuesta' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Nico está eligiendo su apuesta…')).toBeVisible();
  await page2.getByTestId('bj-bet-button').click();
  await bjStand(page2);
  expect((await bjStacks(page2)).reduce((a, b) => a + b, 0)).toBe(0);

  // Cerrar la partida: las fichas pasan a ser el resultado.
  await expect(page.getByTestId('bj-result')).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar partida' }).click();
  await expect(page.getByRole('link', { name: 'Ver resultados y saldos' })).toBeVisible({ timeout: 10000 });
  await context2.close();
});

test('blackjack contra todos con un solo conectado: el resto del grupo es la banca', async ({ page }) => {
  test.setTimeout(90000);
  await login(page, 'Seba');
  await createGroup(page);
  await nav(page, 'Mesa');
  await page.getByText('Quiero jugar yo también').click();
  await page.getByLabel('Tu nick').fill('Seba');
  await page.getByRole('button', { name: 'Crear mi jugador' }).click();
  await expect(page.getByText('Seba (vos)')).toBeVisible();
  // Ana es del grupo pero no se conecta: igual forma parte de la banca.
  await nav(page, 'Jugadores');
  await expect(page.getByRole('heading', { name: 'Jugadores', exact: true })).toBeVisible();
  await addPlayer(page, 'Ana');
  await nav(page, 'Mesa');
  await expect(page.getByText('Seba (vos)')).toBeVisible();
  const start = page.getByRole('button', { name: /Iniciar partida \(1 jugador\)/ });
  await expect(start).toBeEnabled();
  await start.click();
  // Al póker no se puede jugar de a uno; al blackjack contra todos, sí.
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'al menos 2 jugadores conectados' })).toBeVisible();
  await page.getByTestId('game-blackjack').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  // La misma mesa que el póker, con Seba solo sentado y la banca (Ana) fuera del paño.
  await expect(page.getByTestId('felt')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('bj-bank')).toContainText('1 jugador del grupo');
  await expect(page.locator('.pseat')).toHaveCount(1);
  await expect(page.getByTestId('bj-dealer')).toBeVisible();
  await page.getByTestId('bj-bet-button').click();
  // Las cartas van al asiento de quien juega; el croupier muestra una y tapa la otra.
  await expect(page.getByTestId('my-hand').getByRole('img')).toHaveCount(2, { timeout: 10000 });
  await bjStand(page);
  await checkPage(page, 'blackjack contra todos: un solo conectado');
  // Las fichas de Seba y de Ana suman lo mismo que al empezar.
  await expect(page.getByTestId('bj-next')).toBeVisible();
  await page.getByTestId('bj-next').click();
  await expect(page.getByRole('group', { name: 'Tu apuesta' })).toBeVisible({ timeout: 10000 });
});

test('tragamonedas contra todos: gira con la apuesta elegida y se ve en las dos pantallas', async ({ page, browser }) => {
  test.setTimeout(90000);
  const { page2, context2 } = await twoSeated(page, browser);
  await page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ }).click();
  await page.getByTestId('game-slots').click();
  await expect(page.getByLabel('Apuesta mínima por giro')).toBeVisible();
  await expect(page.getByLabel('Apuesta máxima por giro')).toBeVisible();
  await expect(page.getByLabel('Entrada por jugador')).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  for (const p of [page, page2]) await expect(p.getByTestId('slots')).toBeVisible({ timeout: 15000 });
  await checkPage(page, 'tragamonedas: antes de girar');
  // Seba sube la apuesta con + y gira con la barra espaciadora: el resultado aparece cuando frenan los rodillos y Nico lo ve en la lista.
  await expect(page.getByTestId('slot-bet-down')).toBeDisabled();
  await page.getByTestId('slot-bet-up').click();
  await expect(page.getByTestId('slot-bet')).toHaveText('$10');
  await page.getByTestId('slot-reel-2').click();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('slot-result')).toContainText(/a 1|Nada/, { timeout: 10000 });
  await expect(page.getByTestId('slot-spin')).toBeEnabled();
  await expect(page2.getByTestId('slot-feed').locator('li')).toHaveCount(1, { timeout: 10000 });
  for (const n of [0, 1, 2, 3, 4]) await expect(page.getByTestId(`slot-reel-${n}`).locator('.slot-cell')).toHaveCount(3);
  await checkPage(page, 'tragamonedas: después de girar');
  await checkPage(page2, 'tragamonedas: lo que ve el otro');
  await context2.close();
});

test('varias mesas: mientras uno juega al tragamonedas, otro ve la partida y arma la suya', async ({ page, browser }) => {
  test.setTimeout(90000);
  const { page2, context2 } = await twoSeated(page, browser);
  // Nico se levanta y Seba se pone a jugar al tragamonedas solo.
  await page2.getByRole('button', { name: 'Levantarme' }).click();
  await page.getByRole('button', { name: /Iniciar partida \(1 jugador\)/ }).click();
  await page.getByTestId('game-slots').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByTestId('slots')).toBeVisible({ timeout: 15000 });

  // Nico ve la partida en curso (puede entrar) y, debajo, una sala de espera para armar otra.
  const games = page2.getByTestId('games-in-progress');
  await expect(games).toBeVisible({ timeout: 15000 });
  await expect(games.getByTestId('game-in-progress')).toHaveCount(1);
  await expect(games).toContainText('Tragamonedas');
  await expect(games).toContainText('La inició Seba');
  await expect(page2.getByText('Nico (vos)')).toBeVisible();
  await checkPage(page2, 'mesa: partidas en curso y sala de espera');

  // Arma su propio blackjack sin cerrar el tragamonedas.
  await page2.getByRole('button', { name: /Iniciar partida \(1 jugador\)/ }).click();
  await page2.getByTestId('game-blackjack').click();
  await page2.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page2.getByTestId('felt')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('slots')).toBeVisible();

  // Seba puede mirar el blackjack de Nico desde la lista, pero sigue jugando en su tragamonedas.
  await page.goto('/table');
  await expect(page.getByTestId('slots')).toBeVisible({ timeout: 15000 });
  await context2.close();
});

test('ruleta contra todos: fichas que se guardan solas, gira, tablero oculto al girar, repetir jugada y saldos que suman 0', async ({ page, browser }) => {
  test.setTimeout(90000);
  const { page2, context2 } = await twoSeated(page, browser);
  await page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ }).click();
  await page.getByTestId('game-roulette').click();
  await expect(page.getByLabel('Ficha mínima')).toBeVisible();
  // Seba es administrador: él fija la apuesta máxima.
  await expect(page.getByLabel('Apuesta máxima por ronda')).toBeVisible();
  await expect(page.getByLabel('Segundos para apostar')).toBeVisible();
  await expect(page.getByLabel('Entrada por jugador')).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  for (const p of [page, page2]) await expect(p.getByTestId('rou')).toBeVisible({ timeout: 15000 });
  // No hay botones de apostar ni de listo: lo que ponés en el tablero se juega.
  for (const p of [page, page2]) {
    await expect(p.getByRole('button', { name: /^(Apostar|Listo|No apuesto)$/ })).toHaveCount(0);
    await expect(p.getByTestId('rou-repeat')).toBeDisabled();
  }
  await checkPage(page, 'ruleta: tablero');
  // Seba pone 20 al rojo y 10 al 7; Nico, 30 al negro. Se guarda solo y los demás ven el total.
  await page.getByTestId('rou-chip-2').click();
  await page.getByTestId('rou-cell-red').click();
  await page.getByTestId('rou-chip-1').click();
  await page.getByTestId('rou-cell-straight-7').click();
  await expect(page.getByTestId('rou-total')).toContainText('$30');
  await expect(page2.getByTestId('seat-Seba')).toContainText('Apuesta $30', { timeout: 10000 });
  await page2.getByTestId('rou-chip-5').click();
  await page2.getByTestId('rou-cell-black').click();
  await page2.getByTestId('rou-chip-1').click();
  await page2.getByTestId('rou-cell-black').click();
  await page2.getByTestId('rou-cell-black').click();
  await expect(page.getByTestId('seat-Nico')).toContainText('Apuesta $70', { timeout: 10000 });

  // Gira quien inició: mientras gira el tablero se oculta y al terminar vuelve con el resultado.
  await page.getByTestId('rou-spin').click();
  await expect(page.locator('.rou-bet-area.rou-hidden')).toHaveCount(1);
  // Mientras gira no se ven los saldos ni el resultado (ni en el historial); al terminar aparecen.
  await expect(page.getByTestId('seat-Seba').locator('.pseat-stack')).toHaveText('$0');
  await expect(page.getByTestId('rou-result')).toHaveCount(0);
  await expect(page.getByTestId('rou-last')).toContainText('Todavía no salió');
  for (const p of [page, page2]) await expect(p.getByTestId('rou-result')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.rou-bet-area.rou-hidden')).toHaveCount(0);
  await expect(page.getByTestId('seat-Seba').locator('.pseat-stack')).not.toHaveText('$0');
  await expect(page.getByTestId('rou-last').locator('.rou-num')).toHaveCount(1);
  // Análisis mínimo de la partida.
  await page.getByTestId('rou-stats').locator('summary').click();
  await expect(page.getByTestId('rou-stats')).toContainText('Rondas');
  await expect(page.getByTestId('rou-stats')).toContainText('Total apostado');
  const last = async (p: Page) => (await p.getByTestId('rou-last').innerText()).trim();
  expect(await last(page)).toBe(await last(page2));
  await checkPage(page, 'ruleta: resultado');
  await checkPage(page2, 'ruleta: resultado (lector)');
  expect((await bjStacks(page)).reduce((a, b) => a + b, 0)).toBe(0);
  expect((await bjStacks(page2)).reduce((a, b) => a + b, 0)).toBe(0);

  // «Repetir jugada» vuelve a poner lo de la ronda anterior (y abre la ronda nueva).
  await expect(page.getByTestId('rou-repeat')).toBeEnabled();
  await page.getByTestId('rou-repeat').click();
  await expect(page.getByTestId('rou-total')).toContainText('$30');
  await expect(page2.getByTestId('seat-Seba')).toContainText('Apuesta $30', { timeout: 10000 });

  // Con apuestas en juego no se cierra: primero gira.
  await page.getByTestId('rou-spin').click();
  await expect(page.getByTestId('rou-result')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Cerrar partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar partida' }).click();
  await expect(page.getByRole('link', { name: 'Ver resultados y saldos' })).toBeVisible({ timeout: 10000 });
  await context2.close();
});

test('póker: al subir las ciegas todos juegan una mano de blackjack y después sigue el póker', async ({ page, browser, request, isMobile }) => {
  test.setTimeout(120000);
  const { page2, context2 } = await twoSeated(page, browser);
  await page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ }).click();
  await expect(page.getByTestId('bj-interlude-switch')).toBeChecked(); // por defecto, sí
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByTestId('felt')).toBeVisible({ timeout: 15000 });
  // Se juega la primera mano de póker: se retira quien tiene el turno.
  await expect.poll(async () => (await page.getByRole('button', { name: 'Retirarme' }).count()) + (await page2.getByRole('button', { name: 'Retirarme' }).count()), { timeout: 15000 }).toBe(1);
  const actor = (await page.getByRole('button', { name: 'Retirarme' }).count()) > 0 ? page : page2;
  await actor.getByRole('button', { name: 'Retirarme' }).click();
  await expect(page.getByRole('button', { name: 'Repartir próxima mano' })).toBeVisible({ timeout: 10000 });
  // Suben las ciegas: la mano que sigue es de blackjack, una por jugador, con la ciega grande como apuesta.
  await request.post('http://127.0.0.1:3100/e2e/rewind-blinds', { data: { minutes: 16 } });
  await page.getByRole('button', { name: 'Repartir próxima mano' }).click();
  for (const p of [page, page2]) {
    await expect(p.getByRole('heading', { name: /Subieron las ciegas · blackjack 1 de 2/ })).toBeVisible({ timeout: 15000 });
  }
  await expect(page.getByTestId('bj-bet')).toContainText('$40');
  // Se registra en una partida de blackjack aparte; sus fichas (de la entrada) no son las del póker.
  await expect(page.getByTestId('bj-aside')).toContainText('partida de blackjack aparte');
  await checkPage(page, 'interludio de blackjack');
  await bjStand(page);
  await page.getByTestId('bj-next').click();
  await expect(page2.getByRole('heading', { name: /blackjack 2 de 2/ })).toBeVisible({ timeout: 10000 });
  await bjStand(page2);
  // Terminada la vuelta, esa partida de blackjack se cierra sola, con su aviso y el acceso a sus resultados.
  await expect(page.getByTestId('bj-closed')).toBeVisible({ timeout: 10000 });
  await expect(page2.getByTestId('bj-closed')).toBeVisible({ timeout: 10000 });
  await checkPage(page, 'interludio de blackjack: vuelta cerrada');
  // Terminadas las dos manos, sigue el póker con las ciegas nuevas.
  await page.getByRole('button', { name: 'Seguir con el póker' }).click();
  await expect(page.getByTestId('felt')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('blinds')).toContainText('Ciegas $20/$40');
  await expect(page.getByTestId('bj')).toHaveCount(0);
  // La partida de blackjack quedó cerrada y marcada aparte, distinta de la de póker (que sigue abierta).
  // En el celular la mesa reemplaza al menú: se vuelve con la flecha.
  if (isMobile) await page.getByRole('link', { name: 'Volver al menú' }).click();
  await nav(page, 'Temporadas');
  await page.getByRole('link', { name: 'Ver partidas' }).click();
  await expect(page.locator('[data-testid^="session-Blackjack"]')).toContainText('Blackjack');
  await expect(page.locator('[data-testid^="session-Blackjack"]')).toContainText('Cerrada');
  await expect(page.locator('[data-testid^="session-Mesa online"]')).toContainText('Activa');
  await page.locator('[data-testid^="session-Blackjack"]').getByRole('link').first().click();
  await expect(page.getByTestId('game-blackjack')).toBeVisible();
  await context2.close();
});

test('mesa online: salir en medio de la partida; si no queda nadie real se cancela y no se registra', async ({ page, browser }) => {
  test.setTimeout(60000);
  await login(page, 'Seba');
  const code = await createGroup(page);
  await nav(page, 'Mesa');
  await page.getByText('Quiero jugar yo también').click();
  await page.getByLabel('Tu nick').fill('Seba');
  await page.getByRole('button', { name: 'Crear mi jugador' }).click();

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await login(page2, 'Nico', 'reader');
  await page2.goto('/');
  await page2.getByLabel('Código de invitación').fill(code);
  await page2.getByRole('button', { name: 'Unirme' }).click();
  await page2.getByLabel('Tu nick').fill('Nico');
  await page2.getByRole('button', { name: 'Crear mi jugador' }).click();
  await nav(page2, 'Mesa');
  await expect(page2.getByText('Nico (vos)')).toBeVisible();

  const start = page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ });
  await expect(start).toBeEnabled({ timeout: 10000 });
  await start.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByTestId('felt')).toBeVisible();
  await expect(page2.getByTestId('felt')).toBeVisible({ timeout: 10000 });

  // Nico se va en medio de la mano (aunque no le toque): queda afuera y la partida sigue.
  await page2.getByRole('button', { name: 'Salir de la partida' }).click();
  await page2.getByRole('dialog').getByRole('button', { name: 'Salir', exact: true }).click();
  await expect(page2.getByRole('button', { name: /Iniciar partida|Sentarme|Volver a sentarme/ }).first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('felt')).toBeVisible();

  // Seba es el último jugador real: al salir, la partida se cancela.
  await page.getByRole('button', { name: 'Salir de la partida' }).click();
  await expect(page.getByRole('dialog')).toContainText('se cancela y no se registra');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar partida' }).click();
  await expect(page.getByTestId('felt')).toBeHidden({ timeout: 10000 });
  await expect(page.getByText('La partida se canceló y no se registró.')).toBeVisible();

  // No quedó registrada: no hay partidas en la temporada.
  await page.goto('/seasons');
  await page.getByRole('link', { name: 'Ver partidas' }).click();
  await expect(page.getByText('No hay partidas aún')).toBeVisible();
  await context2.close();
});

test('mesa online: al agotarse el tiempo el servidor juega por quien no responde', async ({ page, browser }) => {
  test.setTimeout(60000);
  await login(page, 'Seba');
  const code = await createGroup(page);
  await nav(page, 'Mesa');
  await page.getByText('Quiero jugar yo también').click();
  await page.getByLabel('Tu nick').fill('Seba');
  await page.getByRole('button', { name: 'Crear mi jugador' }).click();

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await login(page2, 'Nico', 'reader');
  await page2.goto('/');
  await page2.getByLabel('Código de invitación').fill(code);
  await page2.getByRole('button', { name: 'Unirme' }).click();
  await page2.getByLabel('Tu nick').fill('Nico');
  await page2.getByRole('button', { name: 'Crear mi jugador' }).click();
  await nav(page2, 'Mesa');
  await expect(page2.getByText('Nico (vos)')).toBeVisible();

  const start = page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ });
  await expect(start).toBeEnabled({ timeout: 10000 });
  await start.click();
  await page.getByLabel('Tiempo por turno (segundos, 0 = sin límite)').fill('5');
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByRole('alert')).toContainText('entre 10 y 300');
  await page.getByLabel('Tiempo por turno (segundos, 0 = sin límite)').fill('10');
  await page.getByLabel('Duplicar las ciegas cada (minutos, 0 = nunca)').fill('3');
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByRole('alert')).toContainText('Las ciegas se duplican cada 0');
  await page.getByLabel('Duplicar las ciegas cada (minutos, 0 = nunca)').fill('15');
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  await expect(page.getByTestId('turn-timer')).toContainText(/0:(0\d|10)/);
  await expect(page2.getByTestId('turn-timer')).toBeVisible({ timeout: 10000 });
  // Nadie actúa: a los ~10 s el servidor se retira por quien tenía el turno, y ambos lo ven.
  for (const p of [page, page2]) {
    await expect(p.getByTestId('last-action')).toContainText('(tiempo agotado)', { timeout: 25000 });
    await expect(p.getByRole('status').filter({ hasText: /ganó|ganaste/ })).toBeVisible();
  }
  // El tic-tac de los últimos segundos lo oye solo quien tenía que decidir, alternando tic y toc.
  const clock = async (p: Page) => (await sfxLog(p)).filter(x => x === 'tick' || x === 'tock');
  const [a, b] = [await clock(page), await clock(page2)];
  expect(Math.max(a.length, b.length)).toBeGreaterThanOrEqual(3);
  expect(Math.min(a.length, b.length)).toBe(0);
  const heard = a.length > 0 ? a : b;
  expect(new Set(heard)).toEqual(new Set(['tick', 'tock']));
  await context2.close();
});

test('mesa online: un administrador agrega jugadores sin usuario y juega por ellos', async ({ page }) => {
  await login(page, 'Seba');
  await createGroup(page);
  await nav(page, 'Jugadores');
  await expect(page.getByRole('heading', { name: 'Jugadores', exact: true })).toBeVisible();
  await addPlayer(page, 'Ana');
  await addPlayer(page, 'Beto');

  // Sin jugador propio igual entra a la mesa: no se le pide elegir un nick.
  await nav(page, 'Mesa');
  await expect(page.getByRole('heading', { name: 'Administrar mesa' })).toBeVisible();
  await expect(page.getByLabel('Tu nick')).toBeHidden(); // la elección de nick queda plegada
  await expect(page.getByRole('button', { name: /Iniciar partida/ })).toBeDisabled();

  await page.getByRole('button', { name: '+ Agregar jugador' }).click();
  await page.getByRole('button', { name: 'Agregar a Ana' }).click();
  await page.getByRole('button', { name: 'Agregar a Beto' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar' }).click();
  await expect(page.getByTestId('admin-seat-Ana')).toContainText('lo jugás vos');
  await checkPage(page, 'mesa: administrar (espera)');

  const start = page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ });
  await expect(start).toBeEnabled();
  await start.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();

  // Ve las cartas de los dos y juega los turnos por ellos.
  await expect(page.getByTestId('felt')).toBeVisible();
  await expect(page.getByTestId('my-hand')).toHaveCount(2);
  await expect(page.getByRole('status').filter({ hasText: 'Te toca jugar por' })).toBeVisible();
  await checkPage(page, 'mesa: administrador jugando por otros');
  await page.getByRole('button', { name: /Igualar|Pasar/ }).click();
  await expect(page.getByTestId('last-action')).toContainText(/igualó|pasó/);
  await page.getByRole('button', { name: 'Retirarme' }).click();
  await expect(page.getByRole('status').filter({ hasText: /ganó/ })).toBeVisible();

  // Reparte y cierra sin estar sentado.
  await page.getByRole('button', { name: 'Cerrar partida' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar partida' }).click();
  await expect(page.getByRole('link', { name: 'Ver resultados y saldos' })).toBeVisible();
});

test('mesa online: al terminar, los jugadores que manejás se muestran juntos y repartir queda a la vista', async ({ page }) => {
  test.setTimeout(60000);
  await login(page, 'Seba');
  await createGroup(page);
  await nav(page, 'Jugadores');
  for (const n of ['Ana', 'Beto', 'Caro', 'Nico']) await addPlayer(page, n);
  await nav(page, 'Mesa');
  await page.getByRole('button', { name: '+ Agregar jugador' }).click();
  for (const n of ['Ana', 'Beto', 'Caro', 'Nico']) await page.getByRole('button', { name: `Agregar a ${n}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: /Iniciar partida \(4 jugadores\)/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByTestId('felt')).toBeVisible();

  // Se retiran tres (jugando por ellos): el cuarto gana solo.
  for (let i = 1; i <= 3; i++) {
    await page.getByRole('button', { name: 'Retirarme' }).click();
    await expect(page.locator('.felt .pseat-folded')).toHaveCount(i);
  }
  await expect(page.getByTestId('hand-result').locator('visible=true')).toBeVisible();

  // Los tres retirados van en una sola fila; quien ganó solo, en la suya (puede mostrar una carta).
  const group = page.getByTestId('show-group');
  await expect(group).toContainText('los jugás vos');
  await expect(page.getByRole('button', { name: /^Mostrar cartas de / })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Repartir próxima mano' })).toBeInViewport();
  await checkPage(page, 'mesa: mostrar cartas de varios');

  // Mostrar las de los tres: pasan a verse en sus asientos y la fila desaparece.
  await page.getByRole('button', { name: 'Mostrar las cartas de los jugadores que manejás', exact: true }).click();
  await expect(group).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Mostrar cartas de / })).toHaveCount(1);
  await expect(page.locator('.felt .pseat .pcard:not(.pcard-own)')).toHaveCount(6);
});

test.describe('conexión remota', () => {
  // Cámara y micrófono falsos del navegador (ver launchOptions en playwright.config.ts).
  test.use({ permissions: ['camera', 'microphone'] });

  test('partida presencial: el remoto entra desde «Mesa», recibe cartas y mesa, escucha siempre y elige ver la transmisión', async ({ page, browser }) => {
    test.setTimeout(120000);
    const hostToken = await login(page, 'Seba');
    const code = await createGroup(page);
    const auth = { authorization: `Bearer ${hostToken}` };

    // El remoto se une al grupo y elige su jugador.
    const context2 = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const page2 = await context2.newPage();
    await login(page2, 'Nico', 'reader');
    await page2.goto('/');
    await page2.getByLabel('Código de invitación').fill(code);
    await page2.getByRole('button', { name: 'Unirme' }).click();
    await page2.getByLabel('Tu nick').fill('Nico');
    await page2.getByRole('button', { name: 'Crear mi jugador' }).click();

    // Partida presencial: Nico (remoto) y Ana en la mesa.
    const groupId = (await (await page.request.get(`${API}/groups`, { headers: auth })).json())[0].id;
    const ana = (await (await page.request.post(`${API}/groups/${groupId}/players`, { headers: auth, data: { name: 'Ana' } })).json()).id;
    const nico = (await (await page.request.get(`${API}/groups/${groupId}/players`, { headers: auth })).json()).find((p: { name: string }) => p.name === 'Nico').id;
    const season = (await (await page.request.get(`${API}/groups/${groupId}/seasons`, { headers: auth })).json())[0].id;
    const session = await (await page.request.post(`${API}/groups/${groupId}/seasons/${season}/sessions`, {
      headers: { ...auth, 'idempotency-key': `e2e-live-${Date.now()}` }, data: { playerIds: [ana, nico], initialBuyIn: 100 },
    })).json();

    // No hay que «abrir» nada: la partida ya tiene su conexión remota, para todos, desde la partida...
    await page.goto(`/sessions/${session.id}`);
    await expect(page.getByTestId('live-enter')).toBeVisible();
    await page2.goto(`/sessions/${session.id}`);
    await expect(page2.getByTestId('live-enter')).toBeVisible();
    // ... y desde «Mesa», que reemplaza a la mesa online mientras haya una partida presencial abierta.
    await nav(page2, 'Mesa');
    await expect(page2.getByRole('heading', { name: '¿Dónde estás?' })).toBeVisible({ timeout: 15000 });
    await checkPage(page2, 'conexión remota: elegir dónde estás');
    await page2.getByRole('button', { name: /Juego a distancia/ }).click();
    await expect(page2.getByRole('heading', { name: /^Jugás a distancia · / })).toBeVisible();
    // El micrófono se prende solo y no hay botón para apagarlo.
    await expect(page2.getByText('Tu micrófono está activo: la mesa te escucha siempre.')).toBeVisible({ timeout: 15000 });
    await expect(page2.getByRole('checkbox', { name: /Micrófono/ })).toHaveCount(0);
    await expect(page2.getByRole('switch', { name: /Micrófono/ })).toHaveCount(0);

    // El host entra a la conexión de la partida y elige «Estoy en la mesa».
    await page.getByTestId('live-enter').click();
    await page.getByRole('button', { name: /Estoy en la mesa/ }).first().click();
    await expect(page.getByRole('heading', { name: /^En la mesa · / })).toBeVisible();
    await expect(page.getByTestId('face-Nico')).toBeVisible({ timeout: 15000 });
    await checkPage(page, 'conexión remota: en la mesa');
    await checkPage(page2, 'conexión remota: a distancia');

    // En la mesa transmite uno solo, con audio: el remoto escucha siempre y elige ver el video.
    await page.getByRole('button', { name: /Cámara trasera/ }).click();
    await expect(page.getByText(/Estás transmitiendo con la cámara trasera/)).toBeVisible({ timeout: 15000 });
    await expect(page2.getByText(/transmite la mesa\./)).toBeVisible({ timeout: 15000 });
    await expect(page2.locator('video.live-table-video')).toHaveCount(0); // el video no se ve hasta elegirlo
    const audio = page2.locator('video.pseat-audio').first();
    await expect.poll(() => audio.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream)?.getAudioTracks().length ?? 0), { timeout: 20000 }).toBe(1);
    expect(await audio.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getVideoTracks().length)).toBe(0);
    await page2.getByRole('button', { name: 'Ver la transmisión' }).click();
    const tableVideo = page2.locator('video.live-table-video');
    await expect(tableVideo).toBeVisible({ timeout: 20000 });
    await expect.poll(() => tableVideo.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 20000 }).toBeGreaterThan(0);
    await page2.getByRole('button', { name: /Dejar de ver la transmisión/ }).click();
    await expect(tableVideo).toHaveCount(0, { timeout: 10000 });

    // El remoto también se ve y se oye: el host ve su cara.
    await expect(page.getByTestId('face-Nico').locator('video.live-face-video')).toBeVisible({ timeout: 20000 });

    // Primero las cartas del remoto; luego flop, turn y river. La foto sale al tocar «Sacar y enviar»: sin confirmación.
    await page.getByTestId('open-shot').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('shot-button')).toBeEnabled({ timeout: 15000 });
    await checkPage(page, 'conexión remota: cámara para cargar las cartas');
    await expect(page.getByTestId('shot-button')).toContainText('Cartas de Nico');
    await page.getByTestId('shot-button').click();
    await expect(page.getByTestId('shot-status')).toHaveText('Enviado: Cartas de Nico ✓', { timeout: 15000 });
    await expect(page2.getByRole('button', { name: 'Ver mis cartas' })).toBeVisible({ timeout: 30000 });
    await expect(page2.getByRole('img', { name: 'Tus cartas' })).toBeHidden();
    await page2.getByRole('button', { name: 'Ver mis cartas' }).click();
    const mine = page2.getByRole('img', { name: 'Tus cartas' });
    await expect(mine).toBeVisible();
    // «Tus cartas» es una sección compacta: no ocupa todo el ancho.
    const feltBox = (await page2.getByTestId('live-felt').boundingBox())!;
    const mineBox = (await mine.boundingBox())!;
    expect(mineBox.width).toBeLessThan(feltBox.width * 0.6);
    // El paso avanzó solo al flop: se envía el flop, el turn y el river con un toque cada uno.
    for (const [street, label] of [['flop', 'Flop'], ['turn', 'Turn'], ['river', 'River']] as const) {
      await expect(page.getByTestId('shot-button')).toContainText(label);
      await page.waitForTimeout(1100);
      await page.getByTestId('shot-button').click();
      await expect(page.getByTestId('shot-status')).toHaveText(`Enviado: ${label} ✓`, { timeout: 15000 });
      await expect(page2.getByTestId(`slot-${street}`).getByRole('img')).toBeVisible({ timeout: 30000 });
    }
    await page.getByRole('button', { name: 'Listo' }).click();
    // Con todas las fotos cargadas, la pantalla de la mesa no se ensancha ni tiene scroll horizontal.
    await checkPage(page, 'conexión remota: en la mesa con las fotos cargadas');
    // El flop ocupa 3/5 del ancho de la mesa; el turn y el river, 1/5 cada uno.
    const flopW = (await page2.getByTestId('slot-flop').boundingBox())!.width;
    const turnW = (await page2.getByTestId('slot-turn').boundingBox())!.width;
    const riverW = (await page2.getByTestId('slot-river').boundingBox())!.width;
    expect(flopW / turnW).toBeGreaterThan(2.6);
    expect(flopW / turnW).toBeLessThan(3.4);
    expect(Math.abs(turnW - riverW)).toBeLessThan(3);
    await checkPage(page2, 'conexión remota: con cartas');

    // Un segundo transmisor no puede: de la mesa transmite una sola persona.
    await expect(page.getByRole('button', { name: 'Detener' })).toBeVisible();
    // Nueva mano: se borran las fotos.
    await page.getByRole('button', { name: /Nueva mano/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Nueva mano' }).click();
    await expect(page2.getByTestId('slot-flop').getByRole('img')).toBeHidden({ timeout: 30000 });
    await expect(page2.getByText('Todavía no te mandaron tus cartas en esta mano.')).toBeVisible();
    await context2.close();
  });
});

test.describe('mesa online: video', () => {
  // Cámara y micrófono falsos del navegador (ver launchOptions en playwright.config.ts).
  test.use({ permissions: ['camera', 'microphone'] });

  test('un jugador transmite, el otro lo ve, y al detener vuelve la inicial', async ({ page, browser }) => {
    test.setTimeout(60000);
    await login(page, 'Seba');
    const code = await createGroup(page);
    await nav(page, 'Mesa');
    await page.getByText('Quiero jugar yo también').click();
    await page.getByLabel('Tu nick').fill('Seba');
    await page.getByRole('button', { name: 'Crear mi jugador' }).click();

    const context2 = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const page2 = await context2.newPage();
    await login(page2, 'Nico', 'reader');
    await page2.goto('/');
    await page2.getByLabel('Código de invitación').fill(code);
    await page2.getByRole('button', { name: 'Unirme' }).click();
    await page2.getByLabel('Tu nick').fill('Nico');
    await page2.getByRole('button', { name: 'Crear mi jugador' }).click();
    await nav(page2, 'Mesa');
    await expect(page2.getByText('Nico (vos)')).toBeVisible();

    const start = page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ });
    await expect(start).toBeEnabled({ timeout: 10000 });
    await start.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
    await expect(page.getByTestId('felt')).toBeVisible();
    await expect(page2.getByTestId('felt')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('img', { name: 'En vivo' })).toBeVisible({ timeout: 10000 });
    await expect(page2.getByRole('img', { name: 'En vivo' })).toBeVisible({ timeout: 10000 });

    // Sin transmitir, nadie tiene video: se ven las iniciales.
    await expect(page2.locator('.pseat-video')).toHaveCount(0);

    // Seba transmite desde el botón de cámara de la barra: se ve a sí mismo y Nico lo recibe por WebRTC (frames reales).
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await page.getByRole('button', { name: 'Transmitir video' }).click();
    await expect(page.getByRole('button', { name: 'Detener transmisión' })).toBeVisible();
    const seba = page2.getByTestId('seat-Seba').locator('video.pseat-video');
    await expect(seba).toBeVisible({ timeout: 15000 });
    await expect.poll(() => seba.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 15000 }).toBeGreaterThan(0);
    await expect(page.getByTestId('seat-Seba').locator('video.pseat-video')).toBeVisible();
    // Audio apagado por defecto: el stream recibido no trae pista de audio.
    expect(await seba.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getAudioTracks().length)).toBe(0);

    // Detener: Nico vuelve a ver la inicial y la cámara de Seba se apaga.
    const sebaTrack = page.evaluate(() => (document.querySelector('video.pseat-video') as HTMLVideoElement).srcObject !== null);
    expect(await sebaTrack).toBe(true);
    await page.getByRole('button', { name: 'Detener transmisión' }).click();
    await expect(page.getByRole('button', { name: 'Transmitir video' })).toBeVisible();
    await expect(page2.locator('.pseat-video')).toHaveCount(0, { timeout: 10000 });
    await expect(page.locator('.pseat-video')).toHaveCount(0);

    // Con micrófono: el otro recibe una pista de audio.
    await page.getByLabel('Micrófono').check();
    await page.getByRole('button', { name: 'Transmitir video' }).click();
    await expect(seba).toBeVisible({ timeout: 15000 });
    await expect.poll(() => seba.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getAudioTracks().length), { timeout: 15000 }).toBe(1);
    await page.getByRole('button', { name: 'Detener transmisión' }).click();
    await expect(page2.locator('.pseat-video')).toHaveCount(0, { timeout: 10000 });

    // Solo micrófono, sin cámara: el otro recibe audio y ve la inicial con el ícono de micrófono, sin video.
    await page.getByLabel('Cámara').uncheck();
    await page.getByRole('button', { name: 'Transmitir audio' }).click();
    await expect(page.getByRole('button', { name: 'Detener transmisión' })).toBeVisible();
    const audio = page2.getByTestId('seat-Seba').locator('video.pseat-audio');
    await expect(audio).toBeAttached({ timeout: 15000 });
    await expect.poll(() => audio.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getAudioTracks().length), { timeout: 15000 }).toBe(1);
    expect(await audio.evaluate((v: HTMLVideoElement) => (v.srcObject as MediaStream).getVideoTracks().length)).toBe(0);
    await expect(page2.getByTestId('seat-Seba').getByRole('img', { name: 'Micrófono activo' })).toBeVisible();
    await expect(page2.locator('.pseat-video')).toHaveCount(0);
    // Con la transmisión en curso, sumar la cámara la reinicia con video y audio.
    // La transmisión se reinicia: el casillero cambia cuando el navegador entrega la cámara.
    await page.getByLabel('Cámara').click();
    await expect(page.getByLabel('Cámara')).toBeChecked();
    await expect(page2.getByTestId('seat-Seba').locator('video.pseat-video')).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Detener transmisión' }).click();
    await expect(page2.locator('.pseat-audio, .pseat-video')).toHaveCount(0, { timeout: 10000 });
    await context2.close();
  });
});

test('mesa online: sin fichas te reparten pero ves tus cartas solo si recomprás', async ({ page, browser }) => {
  test.setTimeout(90000);
  await login(page, 'Seba');
  const code = await createGroup(page);
  const master = await apiLogin(page, MASTER_TOKEN);
  const gid = (await (await page.request.get(`${API}/groups`, { headers: { authorization: `Bearer ${master}` } })).json())[0].id as string;

  // Tres jugadores (por API, para ir rápido); Seba es administrador y solo reparte.
  const players: { name: string; page: Page; token: string; id: string }[] = [];
  for (const name of ['Nico', 'Pablo', 'Caro']) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    const token = await login(p, name, 'reader');
    const auth = { authorization: `Bearer ${token}` };
    await p.request.post(`${API}/groups/join`, { headers: auth, data: { inviteCode: code } });
    const claimed = await p.request.post(`${API}/groups/${gid}/me/player`, { headers: auth, data: { name } });
    players.push({ name, page: p, token, id: (await claimed.json()).id });
    await p.goto('/table');
    await expect(p.getByText(`${name} (vos)`)).toBeVisible();
  }
  const [, pablo] = players;

  await page.goto('/table');
  const start = page.getByRole('button', { name: /Iniciar partida \(3 jugadores\)/ });
  await expect(start).toBeEnabled({ timeout: 15000 });
  await start.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(page.getByTestId('felt')).toBeVisible();

  /** Quien tenga el turno hace `pick`; devuelve cuando `done` se cumple. */
  const play = async (pick: (p: Page) => Promise<boolean>, done: () => Promise<boolean>) => {
    for (let i = 0; i < 40 && !(await done()); i++) {
      for (const pl of players) if (await pick(pl.page)) break;
      await page.waitForTimeout(250);
    }
    expect(await done()).toBe(true);
  };
  const click = async (p: Page, name: RegExp | string) => {
    const b = p.getByRole('button', { name });
    if ((await b.count()) === 0 || !(await b.first().isVisible())) return false;
    await b.first().click();
    return true;
  };

  // Primera mano: todos se retiran y gana quien quede.
  await play(p => click(p, 'Retirarme'), async () => (await page.getByRole('status').filter({ hasText: /ganó|ganaste/ }).count()) > 0);

  // Pablo se queda sin fichas y se reparte otra mano.
  await page.request.post('http://127.0.0.1:3100/e2e/bust', { data: { playerId: pablo.id } });
  await page.getByRole('button', { name: 'Repartir próxima mano' }).click();
  await expect(pablo.page.getByTestId('seat-Pablo')).toContainText('Sin fichas');
  // Le repartieron, pero no ve sus cartas.
  await expect(pablo.page.getByTestId('my-hand')).toHaveCount(0);
  await expect(pablo.page.getByTestId('pending-note')).toContainText('no las ves hasta que recompres');

  // Los demás igualan o pasan hasta que le toca a Pablo: solo puede retirarse (o recomprar).
  await play(
    async p => (p === pablo.page ? false : (await click(p, /^(Igualar|Pasar)/))),
    async () => (await pablo.page.getByRole('button', { name: 'Retirarme' }).count()) > 0,
  );
  await expect(pablo.page.getByRole('button', { name: /^(Igualar|Pasar)/ })).toHaveCount(0);
  await checkPage(pablo.page, 'mesa: sin fichas (pendiente de recompra)');

  // Recompra a tiempo: ve sus cartas y juega.
  await pablo.page.getByLabel('Fichas a recomprar').fill('200');
  await pablo.page.getByRole('button', { name: 'Recomprar' }).click();
  await expect(pablo.page.getByTestId('my-hand').getByRole('img')).toHaveCount(2);
  await expect(pablo.page.getByTestId('pending-note')).toHaveCount(0);
  await expect(pablo.page.getByRole('button', { name: /^Igualar/ })).toBeVisible();
  await expect(pablo.page.getByTestId('seat-Pablo')).not.toContainText('Sin fichas');
  // La recompra se suma al contador de Pablo (y su neto queda en negativo, con signo).
  await expect(pablo.page.getByTestId('seat-Pablo').getByTestId('seat-score')).toContainText('↻1 ·');
});

/** Animación Lottie mínima (un círculo): el e2e no depende del CDN de Google. */
const TINY_LOTTIE = JSON.stringify({
  v: '5.7.0', fr: 30, ip: 0, op: 60, w: 100, h: 100, nm: 't', ddd: 0, assets: [],
  layers: [{
    ddd: 0, ind: 1, ty: 4, nm: 's', sr: 1, ao: 0, ip: 0, op: 60, st: 0,
    ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [50, 50, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } },
    shapes: [{ ty: 'gr', nm: 'g', it: [
      { ty: 'el', nm: 'e', d: 1, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [60, 60] } },
      { ty: 'fl', nm: 'f', c: { a: 0, k: [1, 0.8, 0.2, 1] }, o: { a: 0, k: 100 }, r: 1 },
      { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
    ] }],
  }],
});

test('mesa online: emojis animados desde el botón flotante, estés sentado o no', async ({ page, browser }) => {
  test.setTimeout(90000);
  const fakeCdn = (ctx: import('@playwright/test').BrowserContext) => ctx.route('https://fonts.gstatic.com/**', route => route.fulfill({
    status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: TINY_LOTTIE,
  }));
  await fakeCdn(page.context());
  await login(page, 'Seba');
  const code = await createGroup(page);
  const master = await apiLogin(page, MASTER_TOKEN);
  const gid = (await (await page.request.get(`${API}/groups`, { headers: { authorization: `Bearer ${master}` } })).json())[0].id as string;

  // Dos jugadores (por API, para ir rápido); Seba es administrador y solo mira.
  const players: { name: string; page: Page; id: string }[] = [];
  for (const name of ['Nico', 'Pablo']) {
    const ctx = await browser.newContext();
    await fakeCdn(ctx);
    const p = await ctx.newPage();
    const token = await login(p, name, 'reader');
    const auth = { authorization: `Bearer ${token}` };
    await p.request.post(`${API}/groups/join`, { headers: auth, data: { inviteCode: code } });
    const claimed = await p.request.post(`${API}/groups/${gid}/me/player`, { headers: auth, data: { name } });
    players.push({ name, page: p, id: (await claimed.json()).id });
    await p.goto('/table');
    await expect(p.getByText(`${name} (vos)`)).toBeVisible();
  }
  const [nico, pablo] = players;
  await page.goto('/table');
  await expect(page.getByText('Pablo', { exact: true }).first()).toBeVisible({ timeout: 15000 });

  const fab = (p: Page) => p.getByRole('button', { name: 'Enviar un emoji' });
  const send = async (p: Page, label: string) => {
    await fab(p).click();
    await p.getByRole('group', { name: 'Emojis' }).getByRole('button', { name: label }).click();
  };

  // Sala de espera (nadie está en la mano): el botón flota sobre la página y cualquiera lo ve, sentado o no.
  await fab(nico.page).click();
  await checkPage(nico.page, 'mesa: paleta de emojis');
  await nico.page.getByRole('group', { name: 'Emojis' }).getByRole('button', { name: 'Risa' }).click();
  for (const p of [nico.page, pablo.page, page]) {
    await expect(p.getByTestId('emoji-float')).toContainText('Nico');
    await expect(p.getByTestId('emoji-said')).toHaveText('Nico envió Risa');
  }
  // Cada emoji tiene su sonido en quienes lo reciben.
  for (const p of [nico.page, pablo.page, page]) {
    await expect.poll(() => sfxLog(p)).toContain('emoji:1f602');
  }
  // La animación se descarga y reemplaza al emoji común.
  await expect(page.locator('.emoji-lottie svg').first()).toBeAttached({ timeout: 10000 });
  // El botón descansa lo que el servidor deja pasar.
  await expect(fab(nico.page)).toBeDisabled();
  await expect(fab(nico.page)).toBeEnabled({ timeout: 4000 });

  // Ya en la mesa, el botón está en el paño y el emoji sale desde el asiento de quien lo manda.
  await page.getByRole('button', { name: /Iniciar partida \(2 jugadores\)/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Iniciar partida' }).click();
  await expect(pablo.page.getByTestId('felt')).toBeVisible();
  await expect(pablo.page.locator('.emoji-fab-felt')).toBeVisible();
  await send(nico.page, 'Fuego');
  const floating = pablo.page.getByTestId('emoji-float').last();
  await expect(floating).toContainText('Nico');
  const seat = await pablo.page.locator(`[data-player="${nico.id}"]`).boundingBox();
  const at = await floating.boundingBox();
  expect(Math.abs(at!.x + at!.width / 2 - (seat!.x + seat!.width / 2))).toBeLessThan(70);
  // La capa de emojis es decorativa (aria-hidden) y transitoria: el texto se anuncia por la región aria-live y su contraste
  // varía con el fundido, así que no se mide ahí.
  await checkPage(pablo.page, 'mesa: emoji en el paño', '.emoji-layer');

  // El administrador que solo mira también puede mandar, y los jugadores lo ven con su nombre.
  await expect(fab(page)).toBeEnabled({ timeout: 4000 });
  await send(page, 'Aplausos');
  await expect(pablo.page.getByTestId('emoji-said')).toHaveText('Seba envió Aplausos');

  // Silenciar: se oculta el botón y no se ven los de los demás.
  await pablo.page.getByRole('button', { name: 'Preferencias de la mesa' }).first().click();
  await pablo.page.getByRole('switch', { name: /Emojis/ }).uncheck();
  await pablo.page.getByRole('button', { name: 'Listo' }).click();
  await expect(fab(pablo.page)).toHaveCount(0);
  await expect(fab(nico.page)).toBeEnabled({ timeout: 4000 });
  await send(nico.page, 'Pescador');
  await expect(page.getByTestId('emoji-said')).toHaveText('Nico envió Pescador');
  await expect(pablo.page.getByTestId('emoji-float')).toHaveCount(0);
});
