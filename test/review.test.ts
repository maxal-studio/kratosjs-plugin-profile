import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPanel, type TestPanel } from './panel';

/**
 * Review of the 5.0 session handling: with core's session cache on (`auth({ cacheMs })`),
 * ended sessions must stop at once in this process; when this session cannot be told apart
 * from another by time (same guard, same sign-in millisecond), core's revokeOtherSessions still
 * tells it apart by its id: only the other one ends. The sessions list still marks by time.
 */
const change = (current: string, next: string) => ({ currentPassword: current, newPassword: next, confirmPassword: next });

describe('with the session cache on (cacheMs)', () => {
	let app: TestPanel;
	beforeAll(async () => {
		app = await startPanel({ auth: { cacheMs: 60_000 } as any });
	});
	afterAll(() => app.close());

	it('a password change ends the other sessions now, not when their cache entry expires', async () => {
		const id = await app.user('cache@example.com', 'cache-password-1');
		const token = await app.token(id);
		expect(await app.withToken(token.plainTextToken)).toBe(200);
		const mine = app.client();
		await mine.login({ email: 'cache@example.com', password: 'cache-password-1' });
		const other = app.client();
		await other.login({ email: 'cache@example.com', password: 'cache-password-1' });
		expect((await other.get('/profile')).status).toBe(200); // cached now
		expect((await mine.post('/profile/change-password', change('cache-password-1', 'cache-password-2'))).status).toBe(200);
		expect((await other.get('/profile')).status).toBe(401);
		expect((await mine.get('/profile')).status).toBe(200);
		expect(await app.withToken(token.plainTextToken)).toBe(401);
	});

	it('"sign out other sessions" too', async () => {
		await app.user('cache2@example.com', 'cache2-password-1');
		const mine = app.client();
		await mine.login({ email: 'cache2@example.com', password: 'cache2-password-1' });
		const other = app.client();
		await other.login({ email: 'cache2@example.com', password: 'cache2-password-1' });
		expect((await other.get('/profile')).status).toBe(200);
		expect((await mine.post('/profile/sessions/revoke-others', {})).status).toBe(200);
		expect((await other.get('/profile')).status).toBe(401);
		expect((await mine.get('/profile')).status).toBe(200);
	});
});

describe('two sessions signed in in the same millisecond', () => {
	let app: TestPanel;
	beforeAll(async () => {
		app = await startPanel();
	});
	afterAll(() => app.close());

	/** Two sessions of one user, signed in in the same millisecond (their rows say so). */
	async function twins(email: string, plain: string) {
		const id = await app.user(email, plain);
		const mine = app.client();
		await mine.login({ email, password: plain });
		const other = app.client();
		await other.login({ email, password: plain });
		const rows = await app.store.sessions.listForUser('default', String(id));
		expect(rows).toHaveLength(2);
		const at = rows[0].createdAt;
		for (const row of rows) await app.store.sessions.update(row.idHash, { createdAt: new Date(at) } as any);
		return { id, mine, other };
	}

	it('"sign out other sessions" ends only the other one (told apart by id)', async () => {
		const { mine, other } = await twins('twin@example.com', 'twin-password-1');
		const res = await mine.post<any>('/profile/sessions/revoke-others', {});
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({ sessions: 1, signedOut: false });
		expect((await other.get('/profile')).status).toBe(401);
		expect((await mine.get('/profile')).status).toBe(200);
	});

	it('a password change ends only the other one and keeps this one (new CSRF token)', async () => {
		const { mine, other } = await twins('twin2@example.com', 'twin2-password-1');
		const res = await mine.post<any>('/profile/change-password', change('twin2-password-1', 'twin2-password-2'));
		expect(res.status).toBe(200);
		// The other one, and this session's own id from before the rotation (core ends it too)
		expect(res.body.data).toMatchObject({ sessionsEnded: 2, signedOut: false });
		expect(typeof res.body.csrfToken).toBe('string');
		expect((await other.get('/profile')).status).toBe(401);
		expect((await mine.get('/profile')).status).toBe(200);
	});

	// Core has no public "is this the request's session" for a listed row: the list still
	// marks by sign-in time, and two sign-ins in one millisecond mark neither
	it('the sessions list marks no session as this one', async () => {
		const { mine } = await twins('twin3@example.com', 'twin3-password-1');
		const res = await mine.get<any>('/profile/sessions');
		expect(res.body.data.sessions).toHaveLength(2);
		expect(res.body.data.sessions.filter((s: any) => s.current)).toHaveLength(0);
	});

	it("another user's sessions are never listed or ended", async () => {
		const otherUser = await app.user('bystander@example.com', 'bystander-password-1');
		const bystander = app.client();
		await bystander.login({ email: 'bystander@example.com', password: 'bystander-password-1' });
		await app.user('owner@example.com', 'owner-password-1');
		const owner = app.client();
		await owner.login({ email: 'owner@example.com', password: 'owner-password-1' });
		const listed = await owner.get<any>('/profile/sessions');
		expect(listed.body.data.sessions).toHaveLength(1);
		await owner.post('/profile/sessions/revoke-others', {});
		await owner.post('/profile/change-password', change('owner-password-1', 'owner-password-2'));
		expect((await bystander.get('/profile')).status).toBe(200);
		expect((await app.store.sessions.listForUser('default', String(otherUser))).length).toBe(1);
	});
});
