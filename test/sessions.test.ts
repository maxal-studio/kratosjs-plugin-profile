import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startPanel, type TestPanel } from './panel';

/**
 * The profile plugin on a real 5.0 Panel (guards, sessions, tokens). 4.x called
 * `panel.getAuthManager().revokeSessions/renewSession`, which 5.0 no longer has: a password
 * change silently left every other session and token working. Now a change rotates this
 * session and ends the others and the user's tokens; the Security tab lists sessions and
 * tokens with "sign out other sessions" and "revoke".
 */
let app: TestPanel;

beforeAll(async () => {
	app = await startPanel();
});
afterAll(async () => {
	await app?.close();
});
afterEach(async () => {
	for (const key of app.store.counterKeys()) await app.store.counters.reset(key);
});

const change = (current: string | undefined, next: string) => ({
	...(current !== undefined ? { currentPassword: current } : {}),
	newPassword: next,
	confirmPassword: next,
});

describe('changing the password', () => {
	it('rotates this session and ends the other sessions and the tokens of the user', async () => {
		const id = await app.user('ada@example.com', 'ada-password-1');
		const mine = app.client();
		await mine.login({ email: 'ada@example.com', password: 'ada-password-1' });
		const other = app.client();
		await other.login({ email: 'ada@example.com', password: 'ada-password-1' });
		const token = await app.token(id);
		expect((await other.get('/profile')).status).toBe(200);
		expect(await app.withToken(token.plainTextToken)).toBe(200);

		const before = mine.cookie('kratos_admin_session');
		const res = await mine.post<any>('/profile/change-password', change('ada-password-1', 'ada-password-2'));
		expect(res.status).toBe(200);
		expect(mine.cookie('kratos_admin_session')).not.toBe(before);

		expect((await mine.get('/profile')).status).toBe(200);
		expect((await other.get('/profile')).status).toBe(401);
		expect(await app.withToken(token.plainTextToken)).toBe(401);
		// The old password no longer signs in, the new one does
		await expect(app.client().login({ email: 'ada@example.com', password: 'ada-password-1' })).rejects.toThrow();
		await app.client().login({ email: 'ada@example.com', password: 'ada-password-2' });
	});

	it('without the current password it needs a fresh sign-in or confirmation (password.change)', async () => {
		const id = await app.user('bea@example.com', 'bea-password-1');
		const client = await app.as(id);
		const refused = await client.post<any>('/profile/change-password', change(undefined, 'bea-password-2'));
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('fresh_auth_required');

		await client.post('/auth/confirm', { method: 'password', payload: { password: 'bea-password-1' } });
		const res = await client.post<any>('/profile/change-password', change(undefined, 'bea-password-2'));
		expect(res.status).toBe(200);
		await app.client().login({ email: 'bea@example.com', password: 'bea-password-2' });
	});

	it("counts a wrong current password on core's password factor budget (shared with sign-in and confirm)", async () => {
		const id = await app.user('cleo@example.com', 'cleo-password-1');
		const client = await app.as(id);
		const wrong = await client.post<any>('/profile/change-password', change('not-the-password', 'cleo-password-2'));
		expect(wrong.status).toBe(400);
		expect(wrong.body.code).toBe('current_password_invalid');
		expect((await app.store.counters.get(`factor:password:default:${id}`))?.count).toBe(1);
		for (let i = 1; i < 10; i++) {
			await client.post('/auth/confirm', { method: 'password', payload: { password: 'nope-nope-nope' } });
		}
		const blocked = await client.post<any>('/profile/change-password', change('cleo-password-1', 'cleo-password-2'));
		expect(blocked.status).toBe(429);
	});

	it('takes JSON only (core answers 415 to a form post)', async () => {
		const id = await app.user('dora@example.com', 'dora-password-1');
		const client = await app.as(id);
		const res = await client.post('/profile/change-password', change('dora-password-1', 'dora-password-2'), { form: true });
		expect(res.status).toBe(415);
	});
});

describe('sessions and tokens on the Security tab', () => {
	it("lists the user's sessions (this one marked) and tokens, never their ids or hashes", async () => {
		const id = await app.user('eve@example.com', 'eve-password-1');
		const mine = app.client();
		await mine.login({ email: 'eve@example.com', password: 'eve-password-1' });
		await app.client().login({ email: 'eve@example.com', password: 'eve-password-1' });
		const token = await app.token(id, 'deploy');

		const res = await mine.get<any>('/profile/sessions');
		expect(res.status).toBe(200);
		const { sessions, tokens } = res.body.data;
		expect(sessions).toHaveLength(2);
		expect(sessions.filter((s: any) => s.current)).toHaveLength(1);
		expect(tokens).toEqual([expect.objectContaining({ id: token.id, name: 'deploy' })]);
		const text = JSON.stringify(res.body);
		expect(text).not.toMatch(/idHash|secretHash|confirmations/);
		expect(text).not.toContain(token.plainTextToken);
	});

	it('"sign out other sessions" ends the others and keeps this one and the tokens', async () => {
		const id = await app.user('finn@example.com', 'finn-password-1');
		const mine = app.client();
		await mine.login({ email: 'finn@example.com', password: 'finn-password-1' });
		const other = app.client();
		await other.login({ email: 'finn@example.com', password: 'finn-password-1' });
		const token = await app.token(id);

		const res = await mine.post<any>('/profile/sessions/revoke-others', {});
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ sessions: 1 });
		expect((await mine.get('/profile')).status).toBe(200);
		expect((await other.get('/profile')).status).toBe(401);
		expect(await app.withToken(token.plainTextToken)).toBe(200);
	});

	it("revokes one of the user's tokens, and not another user's", async () => {
		const id = await app.user('gus@example.com', 'gus-password-1');
		const otherId = await app.user('hal@example.com', 'hal-password-1');
		const token = await app.token(id);
		const theirs = await app.token(otherId);
		const client = await app.as(id);

		expect((await client.post(`/profile/tokens/${encodeURIComponent(theirs.id)}/revoke`, {})).status).toBe(404);
		expect(await app.withToken(theirs.plainTextToken)).toBe(200);

		expect((await client.post(`/profile/tokens/${encodeURIComponent(token.id)}/revoke`, {})).status).toBe(200);
		expect(await app.withToken(token.plainTextToken)).toBe(401);
	});
});
