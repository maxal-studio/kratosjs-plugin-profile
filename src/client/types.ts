export interface ProfileMedia {
	key: string;
	bucket?: string;
	url?: string;
}

export interface ProfileData {
	firstname?: string;
	lastname?: string;
	email?: string;
	phone?: string;
	role?: string;
	profileMediaImage?: ProfileMedia | null;
	/** Whether the user has a password (an OAuth-only user sets one after confirming who they are). */
	hasPassword?: boolean;
}

export interface ProfileFormState {
	firstname: string;
	lastname: string;
	email: string;
	phone: string;
	profileMediaImage: ProfileMedia | null;
	/** A photo uploaded through /profile/avatar, not saved on the profile yet */
	pendingImage: PendingAvatar | null;
	/** Preview URL for pending or existing image */
	avatarUrl: string | null;
}

/** What POST /profile/avatar answers: the receipt lets /profile/update accept the key. */
export interface PendingAvatar {
	key: string;
	bucket: string;
	receipt: string;
}

export interface PasswordFormState {
	currentPassword: string;
	newPassword: string;
	confirmPassword: string;
}

export type ProfileTab = 'profile' | 'security';
