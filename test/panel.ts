import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel, entityUsers, hashPassword, password, sessionGuard, tokenGuard, type AuthConfig } from '@maxal_studio/kratosjs';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient, type TestClient } from '@maxal_studio/kratosjs/testing';
import { ProfilePlugin } from '../src/ProfilePlugin';

process.env.NODE_ENV ??= 'test';

export const SECRET = 'a-test-secret-that-is-long-enough-for-the-panel-0123456789';

export interface TestPanel {
	panel: Panel;
	store: MemoryAuthStore;
	User: EntitySchema<any>;
	user(email: string, plain: string | null): Promise<number>;
	client(): TestClient;
	as(userId: number): Promise<TestClient>;
	/** A personal access token of the `api` guard for the user. */
	token(userId: number, name?: string): Promise<{ id: string; plainTextToken: string }>;
	/** GET /api/me with a bearer token: 200 while the token works. */
	withToken(token: string): Promise<number>;
	close(): Promise<void>;
}

/** A real Panel (in-memory SQLite users, MemoryAuthStore, session + token guards) with the profile plugin. */
export async function startPanel(options: { auth?: Partial<AuthConfig> } = {}): Promise<TestPanel> {
	const User = new EntitySchema<any>({
		name: 'User',
		properties: {
			id: { type: 'number', primary: true, autoincrement: true },
			email: { type: 'string', unique: true },
			password: { type: 'string', nullable: true },
			firstname: { type: 'string', nullable: true },
			lastname: { type: 'string', nullable: true },
		} as any,
	});
	const store = new MemoryAuthStore();
	const panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [User], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.auth({
			secret: SECRET,
			store,
			users: { default: entityUsers({ entity: User }) },
			guards: { admin: sessionGuard({ users: 'default' }), api: tokenGuard({ users: 'default' }) },
			methods: [password({ cost: 4 })],
			...options.auth,
		} as AuthConfig);
	panel.route('get', '/api/me', { guard: 'api' }, (req, reply) => reply.json({ id: req.authUser?.id }));
	panel.plugins([new ProfilePlugin()]);
	await panel.start(0);
	const base = () => `http://127.0.0.1:${panel.getHttpAdapter()!.getPort()}`;
	return {
		panel,
		store,
		User,
		async user(email, plain) {
			const em = panel.getEm().fork();
			const row: any = em.create(User, { email, firstname: 'Test', password: plain === null ? null : await hashPassword(plain) });
			await em.flush();
			return row.id;
		},
		client: () => createTestClient(panel),
		as: userId => createTestClient(panel).actingAs({ id: userId }),
		async token(userId, name = 'ci') {
			const created = await panel.auth().tokens.create({ guard: 'api', user: { id: userId }, name, expiresIn: '1d' });
			return { id: created.id, plainTextToken: created.plainText };
		},
		async withToken(token) {
			const res = await fetch(`${base()}/api/me`, { headers: { authorization: `Bearer ${token}` } });
			return res.status;
		},
		close: () => panel.stop(),
	};
}
