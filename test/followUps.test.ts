import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * 5.0 follow-ups on core's wave-7 auth: the current password is checked after reserving an
 * attempt on core's password factor budget (`factors.reserve()`, one atomic count), so parallel
 * wrong guesses can't each be checked; other sessions end through core's
 * `revokeOtherSessions(req)`, which tells this session apart by its id (never by time).
 */
const verifyCalls = vi.hoisted(() => ({ count: 0, delayMs: 0 }));
vi.mock('@maxal_studio/kratosjs', async importOriginal => {
	const core = await importOriginal<typeof import('@maxal_studio/kratosjs')>();
	return {
		...core,
		// A slow check (the profile's own import; core's sign-in uses its own copy)
		verifyPassword: async (plain: string, hash: string) => {
			verifyCalls.count++;
			if (verifyCalls.delayMs) await new Promise(resolve => setTimeout(resolve, verifyCalls.delayMs));
			return core.verifyPassword(plain, hash);
		},
	};
});

const { startPanel } = await import('./panel');
const core = await vi.importActual<typeof import('@maxal_studio/kratosjs')>('@maxal_studio/kratosjs');
type TestPanel = Awaited<ReturnType<typeof startPanel>>;

let app: TestPanel;
beforeAll(async () => {
	app = await startPanel();
});
afterAll(async () => {
	await app?.close();
});
afterEach(async () => {
	verifyCalls.count = 0;
	verifyCalls.delayMs = 0;
	for (const key of app.store.counterKeys()) await app.store.counters.reset(key);
});

const change = (current: string, next: string) => ({ currentPassword: current, newPassword: next, confirmPassword: next });

describe('the current password reserves an attempt before it is checked', () => {
	it('of parallel wrong passwords (slow check) at most factorAttempts.max are checked, the rest answer 429', async () => {
		await app.user('race@example.com', 'race-password-1');
		const client = app.client();
		await client.login({ email: 'race@example.com', password: 'race-password-1' });
		verifyCalls.count = 0;
		verifyCalls.delayMs = 100;
		const max = 10; // core's default factorAttempts.max
		const answers = await Promise.all(
			Array.from({ length: 16 }, (_, i) => client.post<any>('/profile/change-password', change(`guess-${i}`, 'race-password-2'))),
		);
		const statuses = answers.map(a => a.status);
		expect(verifyCalls.count).toBeLessThanOrEqual(max);
		expect(statuses.filter(s => s === 400).length).toBeLessThanOrEqual(max);
		expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(16 - max);
		expect(statuses.every(s => s === 400 || s === 429)).toBe(true);
		// The right one is refused too until the budget resets, and the password is unchanged
		const right = await client.post<any>('/profile/change-password', change('race-password-1', 'race-password-2'));
		expect(right.status).toBe(429);
		const row: any = await app.panel.getEm().fork().findOne(app.User, { email: 'race@example.com' });
		expect(await core.verifyPassword('race-password-1', row.password)).toBe(true);
	}, 30_000);

	it('a right password clears the budget', async () => {
		const id = await app.user('clear@example.com', 'clear-password-1');
		const client = app.client();
		await client.login({ email: 'clear@example.com', password: 'clear-password-1' });
		expect((await client.post('/profile/change-password', change('nope', 'clear-password-2'))).status).toBe(400);
		expect((await app.store.counters.get(`factor:password:default:${id}`))?.count).toBe(1);
		expect((await client.post('/profile/change-password', change('clear-password-1', 'clear-password-2'))).status).toBe(200);
		expect((await app.store.counters.get(`factor:password:default:${id}`))?.count ?? 0).toBe(0);
	});
});

describe('other sessions end by id (core revokeOtherSessions)', () => {
	it('a session renewed by another request a moment ago: the password change ends every session (fail closed)', async () => {
		const id = await app.user('grace@example.com', 'grace-password-1');
		const mine = app.client();
		await mine.login({ email: 'grace@example.com', password: 'grace-password-1' });
		const other = app.client();
		await other.login({ email: 'grace@example.com', password: 'grace-password-1' });
		// Renew this session's id behind its back, as a parallel request would: its id is now in
		// the 10 s rotation grace, and the successor is a row this request can't tell from itself
		const rows = await app.store.sessions.listForUser('default', String(id));
		const oldest = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0]; // `mine` signed in first
		const { rotatedAt: _r, ...successor } = { ...oldest, idHash: 'f'.repeat(64) };
		await app.store.sessions.rotate(oldest.idHash, successor as any, 10_000);
		const res = await mine.post<any>('/profile/change-password', change('grace-password-1', 'grace-password-2'));
		expect(res.status).toBe(200);
		expect(res.body.data.signedOut).toBe(true);
		expect(res.body.csrfToken).toBeUndefined();
		expect((await other.get('/profile')).status).toBe(401);
		expect((await app.store.sessions.listForUser('default', String(id))).length).toBe(0);
	});
});
