import type { DriverKind } from '@maxal_studio/kratosjs';

export interface ProfilePluginOptions {
	/** Name of the user entity (default: 'User') */
	userEntity?: string;
}

interface ProfileConfig {
	userEntity: string;
	driver: DriverKind;
}

let config: ProfileConfig = { userEntity: 'User', driver: 'sql' };

export function setProfileConfig(next: ProfileConfig): void {
	config = next;
}

export function getProfileConfig(): ProfileConfig {
	return config;
}
