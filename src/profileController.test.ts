import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, MediaSigner, hashPassword, issueUploadReceipt, verifyPassword } from '@maxal_studio/kratosjs';
import { changePassword, updateProfile, uploadAvatar, viewProfile } from './profileController';
import { setProfileConfig } from './config';

const USER_ID = '0b0d1a8e-5a3c-4c1e-9a3e-2f1c7d1b9e10';
const signer = new MediaSigner('profile-test-secret-0123456789');

class User {}
let user: Record<string, any>;
/** Wrong passwords per user before 429 in these tests (core's `factorAttempts.max`). */
const MAX = 5;
let auth: ReturnType<typeof fakeAuth>;

/**
 * The part of core's AuthService (`panel.auth()`) the controller uses: the factor budget,
 * fresh auth (fresh unless `stale`), session rotation, the store's sessions and the tokens.
 * The real flow is tested on a real Panel in test/sessions.test.ts.
 */
function fakeAuth() {
	const counts = new Map<string, number>();
	const key = (m: string, s: string, id: string) => `factor:${m}:${s}:${id}`;
	const state = { stale: false };
	return {
		state,
		counts,
		getPanelGuard: () => 'admin',
		getGuard: () => ({ users: 'default' }),
		factors: {
			// Core 5.0's reserve: counted before the check, refused past MAX
			reserve: vi.fn(async (m: string, s: string, id: string) => {
				const next = (counts.get(key(m, s, id)) ?? 0) + 1;
				counts.set(key(m, s, id), next);
				return next > MAX ? 900 : null;
			}),
			succeeded: async (m: string, s: string, id: string) => void counts.delete(key(m, s, id)),
		},
		assertFreshAuth: vi.fn(async () => {
			if (state.stale) throw new HttpError(403, 'Confirm first', { code: 'fresh_auth_required' });
		}),
		rotateSession: vi.fn(async () => 'new-csrf'),
		revokeOtherSessions: vi.fn(async (_req: unknown, options: { tokens?: boolean } = {}) => ({
			sessions: 2,
			tokens: options.tokens ? 2 : 0,
		})),
		revokeSessions: vi.fn(async () => ({ sessions: 3, tokens: 2 })),
		getStore: () => ({ sessions: { listForUser: async () => [] } }),
		tokens: { list: vi.fn(async () => [{ id: 't1' }, { id: 't2' }]), revoke: vi.fn(async () => true) },
	};
}
const findOne = vi.fn();
/** The rows the email lookups search (the signed-in user by default). */
let emailRows: () => Record<string, any>[] = () => [user];

const em = {
	getMetadata: () => ({
		get: () => ({ class: User }),
		find: () => ({ primaryKeys: ['id'], properties: { id: { runtimeType: 'string' } } }),
	}),
	findOne,
	// SQL lookups the plain criteria API can't express (case-insensitive email)
	createQueryBuilder: () => {
		let params: any[] = [];
		const qb: any = {
			where: (_cond: string, p: any[]) => ((params = p), qb),
			limit: () => qb,
			getResult: async () => emailRows().filter(u => String(u.email).toLowerCase() === params[1]),
		};
		return qb;
	},
	assign: (target: any, data: any) => Object.assign(target, data),
	flush: vi.fn(),
};

function request(body: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
	return {
		authUser: { id: USER_ID },
		body,
		panel: {
			getEm: () => em,
			getMediaSigner: () => signer,
			getAuthService: () => auth,
		},
		resolveMediaUrl: async (m: any) => `/uploads/${m.key}`,
		formatMediaKey: async (key: string, bucket?: string) => ({ key, bucket: bucket ?? 'local' }),
		uploadMedia: vi.fn(async (_file: Buffer, options: any) => ({
			key: `${options.path}/abc-${options.filename}`,
			bucket: 'local',
			url: '/uploads/x',
			receipt: 'r',
		})),
		...extra,
	} as any;
}

function reply() {
	const r: any = { statusCode: 200, body: undefined, headers: {} };
	r.header = (name: string, value: string) => {
		r.headers[name] = value;
		return r;
	};
	r.status = (code: number) => {
		r.statusCode = code;
		return r;
	};
	r.json = (body: unknown) => {
		r.body = body;
		return r;
	};
	return r;
}

beforeEach(async () => {
	setProfileConfig({ userEntity: 'User', driver: 'sql' });
	user = {
		id: USER_ID,
		firstname: 'Ada',
		email: 'ada@example.com',
		password: await hashPassword('old-password'),
		resetToken: 'secret-token',
		profileMediaImage: { key: 'avatars/current.png', bucket: 'local' },
	};
	findOne.mockReset().mockImplementation(async () => user);
	emailRows = () => [user];
	auth = fakeAuth();
	em.flush.mockReset();
});

describe('viewProfile', () => {
	it('looks the user up by its UUID and never returns the password hash or other fields', async () => {
		const res = reply();
		await viewProfile(request(), res);
		expect(findOne).toHaveBeenCalledWith(User, { id: USER_ID });
		expect(res.body.data).toMatchObject({ id: USER_ID, firstname: 'Ada', email: 'ada@example.com' });
		expect(res.body.data.password).toBeUndefined();
		expect(res.body.data.resetToken).toBeUndefined();
		expect(res.body.data.profileMediaImage.url).toBe('/uploads/avatars/current.png');
	});
});

describe('updateProfile avatar', () => {
	it('refuses a key that was not uploaded by this user through /profile/avatar', async () => {
		const res = reply();
		await updateProfile(request({ profileMediaImage: 'private/someone-elses-file.pdf' }), res);
		expect(res.statusCode).toBe(400);
		expect(user.profileMediaImage.key).toBe('avatars/current.png');

		const forged = reply();
		await updateProfile(
			request({ profileMediaImage: { key: 'private/x.pdf', bucket: 'local', receipt: 'forged' } }),
			forged,
		);
		expect(forged.statusCode).toBe(400);
	});

	it("refuses another user's receipt", async () => {
		const receipt = issueUploadReceipt(signer, { userId: 'someone-else', bucket: 'local', key: 'avatars/new.png' });
		const res = reply();
		await updateProfile(request({ profileMediaImage: { key: 'avatars/new.png', bucket: 'local', receipt } }), res);
		expect(res.statusCode).toBe(400);
	});

	it('refuses a receipt from the global media upload route (it skips the avatar checks)', async () => {
		const receipt = issueUploadReceipt(signer, { userId: USER_ID, bucket: 'local', key: 'avatars/abc-avatar.png' });
		const res = reply();
		await updateProfile(
			request({ profileMediaImage: { key: 'avatars/abc-avatar.png', bucket: 'local', receipt } }),
			res,
		);
		expect(res.statusCode).toBe(400);
		expect(user.profileMediaImage.key).toBe('avatars/current.png');
	});

	it('accepts a new avatar with its receipt, keeps the current one, and removes on null', async () => {
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64');
		const uploaded = reply();
		await uploadAvatar(request({ file: png, contentType: 'image/png' }), uploaded);
		const { key, bucket, receipt } = uploaded.body.data;
		expect(key).toBe('avatars/abc-avatar.png');

		const res = reply();
		await updateProfile(request({ profileMediaImage: { key, bucket, receipt } }), res);
		expect(res.statusCode).toBe(200);
		expect(user.profileMediaImage).toEqual({ key: 'avatars/abc-avatar.png', bucket: 'local' });
		expect(res.body.data.password).toBeUndefined();

		// The receipt is bound to the key and the user
		const otherKey = reply();
		await updateProfile(request({ profileMediaImage: { key: 'avatars/other.png', bucket, receipt } }), otherKey);
		expect(otherKey.statusCode).toBe(400);

		const same = reply();
		await updateProfile(request({ firstname: 'Grace', profileMediaImage: 'avatars/abc-avatar.png' }), same);
		expect(same.statusCode).toBe(200);
		expect(user.firstname).toBe('Grace');

		const removed = reply();
		await updateProfile(request({ profileMediaImage: null }), removed);
		expect(user.profileMediaImage).toBeNull();
	});

	it('only writes the editable fields', async () => {
		const res = reply();
		await updateProfile(request({ firstname: 'Grace', password: 'x', role: 1 }), res);
		expect(user.firstname).toBe('Grace');
		expect(await verifyPassword('old-password', user.password)).toBe(true);
		expect(user.role).toBeUndefined();
	});
});

describe('changePassword', () => {
	const body = { newPassword: 'new-password-1', confirmPassword: 'new-password-1' };

	it('requires the current password, or fresh auth without it', async () => {
		auth.state.stale = true;
		const missing = reply();
		await changePassword(request(body), missing);
		expect(missing.statusCode).toBe(403);
		expect(missing.body.code).toBe('fresh_auth_required');
		expect(auth.assertFreshAuth).toHaveBeenCalledWith(expect.anything(), 'password.change');

		const wrong = reply();
		await changePassword(request({ ...body, currentPassword: 'not-it' }), wrong);
		expect(wrong.statusCode).toBe(400);
		expect(await verifyPassword('old-password', user.password)).toBe(true);
		expect(em.flush).not.toHaveBeenCalled();
	});

	it('changes it with the right current password', async () => {
		const res = reply();
		await changePassword(request({ ...body, currentPassword: 'old-password' }), res);
		expect(res.statusCode).toBe(200);
		expect(await verifyPassword('new-password-1', user.password)).toBe(true);
	});

	it('rotates this session, ends the others and revokes the tokens after a change', async () => {
		const res = reply();
		await changePassword(request({ ...body, currentPassword: 'old-password' }), res);
		expect(res.statusCode).toBe(200);
		expect(auth.rotateSession).toHaveBeenCalled();
		// Core ends the other sessions by this session's id, and the tokens with them
		expect(auth.revokeOtherSessions).toHaveBeenCalledWith(expect.anything(), { tokens: true });
		expect(res.body.data).toEqual({ sessionsEnded: 2, tokensRevoked: 2, signedOut: false });
		expect(res.body.csrfToken).toBe('new-csrf');
	});

	it("limits wrong current passwords on core's password factor budget (429), even if the right one comes next", async () => {
		for (let i = 0; i < MAX; i++) {
			const wrong = reply();
			await changePassword(request({ ...body, currentPassword: `guess-${i}` }), wrong);
			expect(wrong.statusCode).toBe(400);
		}
		const limited = reply();
		await changePassword(request({ ...body, currentPassword: 'old-password' }), limited);
		expect(limited.statusCode).toBe(429);
		expect(limited.body.code).toBe('too_many_attempts');
		expect(Number(limited.headers['Retry-After'])).toBeGreaterThan(0);
		expect(await verifyPassword('old-password', user.password)).toBe(true);

		// The email change shares the limit
		const email = reply();
		await updateProfile(request({ email: 'x@example.com', currentPassword: 'old-password' }), email);
		expect(email.statusCode).toBe(429);
	});

	it('clears the count after the right password', async () => {
		for (let i = 0; i < 4; i++) await changePassword(request({ ...body, currentPassword: `guess-${i}` }), reply());
		const ok = reply();
		await changePassword(request({ ...body, currentPassword: 'old-password' }), ok);
		expect(ok.statusCode).toBe(200);
		expect(auth.counts.get(`factor:password:default:${USER_ID}`)).toBeUndefined();
	});

	it('refuses passwords longer than bcrypt reads', async () => {
		const long = 'x'.repeat(73);
		const res = reply();
		await changePassword(
			request({ currentPassword: 'old-password', newPassword: long, confirmPassword: long }),
			res,
		);
		expect(res.statusCode).toBe(400);
	});
});

describe('uploadAvatar', () => {
	const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');

	it('stores a real image under avatars/ with a name from its type, through req.uploadMedia', async () => {
		const req = request({ file: png, contentType: 'image/png', filename: 'evil.html' });
		const res = reply();
		await uploadAvatar(req, res);
		expect(res.statusCode).toBe(200);
		expect(req.uploadMedia).toHaveBeenCalledWith(
			expect.any(Buffer),
			expect.objectContaining({ path: 'avatars', filename: 'avatar.png', contentType: 'image/png' }),
		);
		// Its own receipt, not the media route's: only it lets /profile/update take the key
		expect(res.body.data.receipt).toEqual(expect.any(String));
		expect(res.body.data.receipt).not.toBe('r');
	});

	it('answers 400 (not 500) for content types named like Object.prototype members', async () => {
		for (const contentType of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
			const req = request({ file: png, contentType });
			const res = reply();
			await uploadAvatar(req, res);
			expect(res.statusCode).toBe(400);
			expect(req.uploadMedia).not.toHaveBeenCalled();
		}
	});

	it('refuses other types and bytes that do not match the type', async () => {
		for (const body of [
			{ file: png, contentType: 'image/svg+xml' },
			{ file: Buffer.from('<html>').toString('base64'), contentType: 'image/png' },
			{ contentType: 'image/png' },
		]) {
			const req = request(body);
			const res = reply();
			await uploadAvatar(req, res);
			expect(res.statusCode).toBe(400);
			expect(req.uploadMedia).not.toHaveBeenCalled();
		}
	});

	it('refuses images over 5 MB', async () => {
		const big = Buffer.alloc(5 * 1024 * 1024 + 1);
		big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const res = reply();
		await uploadAvatar(request({ file: big.toString('base64'), contentType: 'image/png' }), res);
		expect(res.statusCode).toBe(413);
	});
});

describe('updateProfile email', () => {
	const other = { id: 'other-user', email: 'grace@example.com' };
	beforeEach(() => {
		emailRows = () => [user, other];
		findOne.mockImplementation(async (_entity: unknown, where: any) =>
			'email' in where ? ([user, other].find(u => u.email === where.email) ?? null) : user,
		);
	});

	it('needs the current password to change the email', async () => {
		const missing = reply();
		await updateProfile(request({ email: 'new@example.com' }), missing);
		expect(missing.statusCode).toBe(400);

		const wrong = reply();
		await updateProfile(request({ email: 'new@example.com', currentPassword: 'nope' }), wrong);
		expect(wrong.statusCode).toBe(400);
		expect(user.email).toBe('ada@example.com');
		expect(em.flush).not.toHaveBeenCalled();

		const ok = reply();
		await updateProfile(request({ email: ' New@Example.com ', currentPassword: 'old-password' }), ok);
		expect(ok.statusCode).toBe(200);
		// Stored the way sign-in looks it up (core lowercases the login email)
		expect(user.email).toBe('new@example.com');
	});

	it('a user without a password (OAuth only) changes it with fresh auth (email.change)', async () => {
		user.password = null;
		auth.state.stale = true;
		const refused = reply();
		await updateProfile(request({ email: 'new@example.com' }), refused);
		expect(refused.statusCode).toBe(403);
		expect(auth.assertFreshAuth).toHaveBeenCalledWith(expect.anything(), 'email.change');
		expect(user.email).toBe('ada@example.com');

		auth.state.stale = false;
		const ok = reply();
		await updateProfile(request({ email: 'new@example.com' }), ok);
		expect(ok.statusCode).toBe(200);
		expect(user.email).toBe('new@example.com');
	});

	it('keeps the same address (any case) without a password', async () => {
		const res = reply();
		await updateProfile(request({ email: 'ADA@example.com', firstname: 'Ada' }), res);
		expect(res.statusCode).toBe(200);
		expect(user.email).toBe('ada@example.com');
	});

	it('refuses an invalid address and one another user has', async () => {
		const invalid = reply();
		await updateProfile(request({ email: 'not-an-email', currentPassword: 'old-password' }), invalid);
		expect(invalid.statusCode).toBe(400);

		const taken = reply();
		await updateProfile(request({ email: 'Grace@example.com', currentPassword: 'old-password' }), taken);
		expect(taken.statusCode).toBe(409);
		expect(user.email).toBe('ada@example.com');
	});

	it('finds an address another user has in any letter case (SQL)', async () => {
		const legacy = { id: 'legacy-user', email: 'Grace.Hopper@Example.com' };
		emailRows = () => [user, legacy];
		const taken = reply();
		await updateProfile(request({ email: 'grace.hopper@example.com', currentPassword: 'old-password' }), taken);
		expect(taken.statusCode).toBe(409);
		expect(user.email).toBe('ada@example.com');
	});

	it('finds an address another user has in any letter case (MongoDB)', async () => {
		setProfileConfig({ userEntity: 'User', driver: 'mongo' });
		const legacy = { id: 'legacy-user', email: 'Grace.Hopper@Example.com' };
		findOne.mockImplementation(async (_entity: unknown, where: any) =>
			'email' in where
				? ([user, legacy].find(u =>
						where.email instanceof RegExp ? where.email.test(u.email) : u.email === where.email,
					) ?? null)
				: user,
		);
		const taken = reply();
		await updateProfile(request({ email: 'grace.hopper@example.com', currentPassword: 'old-password' }), taken);
		expect(taken.statusCode).toBe(409);

		// The address is matched whole and literally ('.' is no wildcard)
		const free = reply();
		await updateProfile(request({ email: 'gracexhopper@example.com', currentPassword: 'old-password' }), free);
		expect(free.statusCode).toBe(200);
	});

	it('answers 409 when the database refuses a duplicate', async () => {
		em.flush.mockRejectedValueOnce(Object.assign(new Error('Duplicate entry'), { name: 'UniqueConstraintViolationException' }));
		const res = reply();
		await updateProfile(request({ email: 'race@example.com', currentPassword: 'old-password' }), res);
		expect(res.statusCode).toBe(409);
	});

	it('refuses non-text values for text fields', async () => {
		const res = reply();
		await updateProfile(request({ firstname: { $ne: null } }), res);
		expect(res.statusCode).toBe(400);
		expect(user.firstname).toBe('Ada');
	});
});

describe('error answers', () => {
	it('use the panel error shape (message, code), keeping `error` for older clients', async () => {
		const missing = reply();
		await changePassword(request({ newPassword: 'x' }), missing);
		expect(missing.statusCode).toBe(400);
		expect(missing.body).toMatchObject({ code: 'all_fields_required', message: expect.any(String) });
		expect(missing.body.error).toBe(missing.body.message);

		findOne.mockImplementation(async () => null);
		const gone = reply();
		await viewProfile(request({}), gone);
		expect(gone.statusCode).toBe(404);
		expect(gone.body).toMatchObject({ code: 'user_not_found' });
	});
});
