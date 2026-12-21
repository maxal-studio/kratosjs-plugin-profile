import React, { useCallback, useEffect, useState } from 'react';
import { authenticatedFetch, Button, Card, ErrorAlert, Spinner, useToast, useTranslation } from '@maxal_studio/kratosjs-react';

/** A session as GET /profile/sessions lists it (never its id). */
interface SessionInfo {
	guard: string;
	createdAt: string;
	lastSeenAt: string;
	expiresAt: string;
	ip?: string;
	userAgent?: string;
	current: boolean;
}

interface TokenInfo {
	id: string;
	name: string;
	abilities: string[];
	createdAt: string;
	lastUsedAt: string | null;
	expiresAt: string | null;
}

interface IdentityInfo {
	provider: string;
	emailAtLink?: string | null;
	createdAt: string;
}

interface ProviderInfo {
	name: string;
	label: string;
	type: string;
}

const date = (value: string | null | undefined) => (value ? new Date(value).toLocaleString() : '');

async function readJson(response: Response): Promise<any> {
	try {
		return await response.json();
	} catch {
		return {};
	}
}

/**
 * The Security tab's lists (KratosJs 5): where the user is signed in, with "sign out other
 * sessions"; their personal access tokens, each with "revoke"; and the OAuth accounts linked
 * to them (core's `/auth/identities` routes), with connect and disconnect. Writes that need
 * a fresh sign-in get core's confirm dialog through `authenticatedFetch`.
 */
export function SecuritySessions({ apiBaseUrl }: { apiBaseUrl: string }) {
	const { t } = useTranslation();
	const toast = useToast();
	const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
	const [tokens, setTokens] = useState<TokenInfo[]>([]);
	const [identities, setIdentities] = useState<IdentityInfo[]>([]);
	const [providers, setProviders] = useState<ProviderInfo[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		setError(null);
		try {
			const response = await authenticatedFetch(`${apiBaseUrl}/profile/sessions`, {}, apiBaseUrl);
			const result = await readJson(response);
			if (!response.ok) throw new Error(result.message || t('profile:sessions.load_failed'));
			setSessions(result.data?.sessions ?? []);
			setTokens(result.data?.tokens ?? []);
		} catch (err: any) {
			setSessions([]);
			setError(err?.message || t('profile:sessions.load_failed'));
		}
		// Linked accounts: only when the panel offers OAuth sign-in
		try {
			const [ids, offered] = await Promise.all([
				authenticatedFetch(`${apiBaseUrl}/auth/identities`, {}, apiBaseUrl),
				authenticatedFetch(`${apiBaseUrl}/auth/providers`, {}, apiBaseUrl),
			]);
			const idsBody = ids.ok ? await readJson(ids) : {};
			const offeredBody = offered.ok ? await readJson(offered) : {};
			setIdentities(Array.isArray(idsBody.identities) ? idsBody.identities : []);
			setProviders(
				(Array.isArray(offeredBody.providers) ? offeredBody.providers : []).filter(
					(p: ProviderInfo) => p?.type === 'oauth',
				),
			);
		} catch {
			setIdentities([]);
			setProviders([]);
		}
	}, [apiBaseUrl, t]);

	useEffect(() => {
		void load();
	}, [load]);

	const post = async (key: string, path: string, body: unknown = {}) => {
		setBusy(key);
		setError(null);
		try {
			const response = await authenticatedFetch(
				`${apiBaseUrl}${path}`,
				{ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
				apiBaseUrl,
			);
			const result = await readJson(response);
			if (!response.ok) throw new Error(result.message || t('profile:identities.failed'));
			return result;
		} catch (err: any) {
			setError(err?.message || t('profile:identities.failed'));
			return null;
		} finally {
			setBusy(null);
		}
	};

	const revokeOthers = async () => {
		const result = await post('others', '/profile/sessions/revoke-others');
		if (result) {
			toast.success(result.message);
			await load();
		}
	};

	const revokeToken = async (id: string) => {
		const result = await post(`token:${id}`, `/profile/tokens/${encodeURIComponent(id)}/revoke`);
		if (result) {
			toast.success(t('profile:tokens.revoked'));
			await load();
		}
	};

	const link = async (provider: string) => {
		const result = await post(`link:${provider}`, `/auth/identities/${encodeURIComponent(provider)}/link`, {
			redirect: window.location.pathname + window.location.search,
		});
		if (result?.url) window.location.assign(result.url);
	};

	const unlink = async (provider: string) => {
		const result = await post(`unlink:${provider}`, `/auth/identities/${encodeURIComponent(provider)}/unlink`);
		if (result) {
			toast.success(t('profile:identities.unlinked', { provider }));
			await load();
		}
	};

	if (sessions === null) {
		return (
			<div className="flex items-center justify-center py-8">
				<Spinner />
			</div>
		);
	}

	const others = sessions.filter(s => !s.current).length;
	const linked = new Set(identities.map(i => i.provider));
	const labelOf = (name: string) => providers.find(p => p.name === name)?.label ?? name;

	return (
		<div className="space-y-6">
			{error && <ErrorAlert message={error} onDismiss={() => setError(null)} />}

			<Card>
				<div className="space-y-4">
					<div>
						<h2 className="text-base font-semibold text-fg">{t('profile:sessions.title')}</h2>
						<p className="text-sm text-fg-secondary mt-1">{t('profile:sessions.description')}</p>
					</div>
					<ul className="space-y-2">
						{sessions.map((session, index) => (
							<li key={index} className="flex items-center justify-between gap-4">
								<div className="min-w-0">
									<p className="text-sm font-medium text-fg">
										{session.userAgent || t('profile:sessions.unknown_device')}
										{session.ip ? ` · ${session.ip}` : ''}
									</p>
									<p className="text-xs text-fg-secondary">
										{session.current
											? t('profile:sessions.current')
											: t('profile:sessions.last_seen', { date: date(session.lastSeenAt) })}
									</p>
								</div>
							</li>
						))}
					</ul>
					<div className="flex justify-end">
						<Button
							variant="secondary"
							loading={busy === 'others'}
							disabled={others === 0 || busy !== null}
							onClick={revokeOthers}>
							{others === 0 ? t('profile:sessions.none_other') : t('profile:sessions.revoke_others')}
						</Button>
					</div>
				</div>
			</Card>

			<Card>
				<div className="space-y-4">
					<div>
						<h2 className="text-base font-semibold text-fg">{t('profile:tokens.title')}</h2>
						<p className="text-sm text-fg-secondary mt-1">{t('profile:tokens.description')}</p>
					</div>
					{tokens.length === 0 ? (
						<p className="text-sm text-fg-secondary">{t('profile:tokens.none')}</p>
					) : (
						<ul className="space-y-2">
							{tokens.map(token => (
								<li key={token.id} className="flex items-center justify-between gap-4">
									<div className="min-w-0">
										<p className="text-sm font-medium text-fg">{token.name}</p>
										<p className="text-xs text-fg-secondary">
											{token.lastUsedAt
												? t('profile:tokens.last_used', { date: date(token.lastUsedAt) })
												: t('profile:tokens.never_used')}
											{token.expiresAt ? ` · ${t('profile:tokens.expires', { date: date(token.expiresAt) })}` : ''}
										</p>
									</div>
									<Button
										variant="danger"
										size="sm"
										loading={busy === `token:${token.id}`}
										disabled={busy !== null}
										onClick={() => revokeToken(token.id)}>
										{t('profile:tokens.revoke')}
									</Button>
								</li>
							))}
						</ul>
					)}
				</div>
			</Card>

			{providers.length > 0 && (
				<Card>
					<div className="space-y-4">
						<div>
							<h2 className="text-base font-semibold text-fg">{t('profile:identities.title')}</h2>
							<p className="text-sm text-fg-secondary mt-1">{t('profile:identities.description')}</p>
						</div>
						<ul className="space-y-2">
							{providers.map(provider => {
								const identity = identities.find(i => i.provider === provider.name);
								return (
									<li key={provider.name} className="flex items-center justify-between gap-4">
										<div className="min-w-0">
											<p className="text-sm font-medium text-fg">{labelOf(provider.name)}</p>
											{identity && (
												<p className="text-xs text-fg-secondary">
													{identity.emailAtLink ? `${identity.emailAtLink} · ` : ''}
													{t('profile:identities.linked_on', { date: date(identity.createdAt) })}
												</p>
											)}
										</div>
										{linked.has(provider.name) ? (
											<Button
												variant="secondary"
												size="sm"
												loading={busy === `unlink:${provider.name}`}
												disabled={busy !== null}
												onClick={() => unlink(provider.name)}>
												{t('profile:identities.unlink')}
											</Button>
										) : (
											<Button
												variant="secondary"
												size="sm"
												loading={busy === `link:${provider.name}`}
												disabled={busy !== null}
												onClick={() => link(provider.name)}>
												{t('profile:identities.link', { provider: provider.label })}
											</Button>
										)}
									</li>
								);
							})}
						</ul>
					</div>
				</Card>
			)}
		</div>
	);
}
