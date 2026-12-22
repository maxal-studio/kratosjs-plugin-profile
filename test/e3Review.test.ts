import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startPanel, type TestPanel } from './panel';

/**
 * E3 review: the password change when this session can't keep its id apart from a successor.
 * Whatever goes wrong with this session's new id, the password change must not leave another
 * session or a token alive, and it must say `signedOut: true` when it ended this one too.
 */
let app: TestPanel;
beforeAll(async () => {
	app = await startPanel();
});
afterAll(async () => {
	await app?.close();
});
afterEach(() => {
	vi.restoreAllMocks();
});

const change = (current: string, next: string) => ({ currentPassword: current, newPassword: next, confirmPassword: next });

/** Renew a session's id behind the request's back, as a parallel request would (10 s grace). */
async function renew(id: number, idHash: string, successorId: string): Promise<void> {
	const row = (await app.store.sessions.listForUser('default', String(id))).find(r => r.idHash === idHash)!;
	const { rotatedAt: _r, ...successor } = { ...row, idHash: successorId };
	await app.store.sessions.rotate(idHash, successor as any, 10_000);
}

async function oldestSession(id: number) {
	const rows = await app.store.sessions.listForUser('default', String(id));
	return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
}

describe('a password change on a session renewed by another request', () => {
	it('presented id in its grace (409 session_rotated): every token ends too, and the new password is saved', async () => {
		const id = await app.user('grace-tokens@example.com', 'grace-tokens-1');
		const token = await app.token(id);
		const mine = app.client();
		await mine.login({ email: 'grace-tokens@example.com', password: 'grace-tokens-1' });
		await renew(id, (await oldestSession(id)).idHash, 'a'.repeat(64));
		const res = await mine.post<any>('/profile/change-password', change('grace-tokens-1', 'grace-tokens-2'));
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ signedOut: true, tokensRevoked: 1 });
		expect(await app.withToken(token.plainTextToken)).toBe(401);
		expect(await app.store.sessions.listForUser('default', String(id))).toHaveLength(0);
		// The change itself happened: the new password signs in, the old one does not
		expect((await app.client().login({ email: 'grace-tokens@example.com', password: 'grace-tokens-2' })).status).toBe(200);
		await expect(app.client().login({ email: 'grace-tokens@example.com', password: 'grace-tokens-1' })).rejects.toThrow();
	});

	it('renewed between the check and the rotation (rotateSession loses the race): every session ends, signedOut: true', async () => {
		const id = await app.user('race-rotate@example.com', 'race-rotate-1');
		const token = await app.token(id);
		const mine = app.client();
		await mine.login({ email: 'race-rotate@example.com', password: 'race-rotate-1' });
		const other = app.client();
		await other.login({ email: 'race-rotate@example.com', password: 'race-rotate-1' });
		const store = app.store.sessions;
		const rotate = store.rotate.bind(store);
		let raced = false;
		// Another request of this browser renews the id just before this one does
		vi.spyOn(store, 'rotate').mockImplementation(async (oldIdHash: string, next: any, graceMs: number) => {
			if (!raced) {
				raced = true;
				await renew(id, oldIdHash, 'b'.repeat(64));
			}
			return rotate(oldIdHash, next, graceMs);
		});
		const res = await mine.post<any>('/profile/change-password', change('race-rotate-1', 'race-rotate-2'));
		expect(raced).toBe(true);
		expect(res.status).toBe(200);
		// This session's id was not renewed by this request: it can't be kept apart from the
		// successor, so nothing is kept (before: the successor ended, the old id lived on in its
		// grace, and the answer said signedOut: false)
		expect(res.body.data.signedOut).toBe(true);
		expect(res.body.csrfToken).toBeUndefined();
		expect(await app.store.sessions.listForUser('default', String(id))).toHaveLength(0);
		expect((await other.get('/profile')).status).toBe(401);
		expect((await mine.get('/profile')).status).toBe(401);
		expect(await app.withToken(token.plainTextToken)).toBe(401);
	});
});

describe('"sign out other sessions" on a session renewed by another request', () => {
	it('answers 409 session_rotated and ends nothing (the client can try again)', async () => {
		const id = await app.user('grace-others@example.com', 'grace-others-1');
		const mine = app.client();
		await mine.login({ email: 'grace-others@example.com', password: 'grace-others-1' });
		const other = app.client();
		await other.login({ email: 'grace-others@example.com', password: 'grace-others-1' });
		await renew(id, (await oldestSession(id)).idHash, 'c'.repeat(64));
		const res = await mine.post<any>('/profile/sessions/revoke-others', {});
		expect(res.status).toBe(409);
		expect(res.body.code).toBe('session_rotated');
		expect((await other.get('/profile')).status).toBe(200);
	});
});
