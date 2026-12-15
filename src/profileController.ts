import {
  KratosRequest,
  KratosReply,
  t,
  primaryKeyWhere,
  hashPassword,
  verifyPassword,
  HttpError,
  MediaSigner,
  sendError,
} from "@maxal_studio/kratosjs";
import { getProfileConfig } from "./config";

/**
 * Answer an error in the panel's shape (`{ message, code, requestId }`, through
 * `panel.http({ formatError })`). `error` stays as a copy of `message` for older clients.
 */
function fail(res: KratosReply, status: number, message: string, code: string): void {
  sendError(res, new HttpError(status, message, { code }), undefined, { legacyErrorField: true });
}

/**
 * The user fields the profile page reads. Nothing else leaves the server: the user
 * row also holds the password hash and whatever the app stores on it.
 */
export const PROFILE_FIELDS = [
  "id",
  "name",
  "firstname",
  "lastname",
  "email",
  "phone",
  "profileMediaImage",
] as const;

/** The text fields a user may change on their own profile (the email is handled apart). */
const EDITABLE_FIELDS = ["firstname", "lastname", "phone"] as const;

/** Longest value accepted for a profile text field. */
const MAX_FIELD_LENGTH = 255;

/** A plain address check (the client runs the same one); 254 is the SMTP limit. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Wrong current passwords accepted per user before 429, and the window they count in. */
export const PASSWORD_ATTEMPTS = 5;
const PASSWORD_WINDOW_MS = 15 * 60 * 1000;

/**
 * Check the user's current password, counting wrong answers per user in the panel's
 * rate-limit store: a stolen session can't guess it. The attempt is counted before the
 * password is checked (and the count cleared when it is right), so parallel requests
 * can't all be checked before the first one is counted: at most `PASSWORD_ATTEMPTS`
 * guesses per window are ever verified. Answers 400 or 429 itself and returns false
 * when the request must stop.
 */
async function checkCurrentPassword(
  req: KratosRequest,
  res: KratosReply,
  user: any,
  password: string,
): Promise<boolean> {
  const store = req.panel?.getRateLimitStore?.();
  const key = `profile:password:${user.id}`;
  const entry = store ? await store.increment(key, PASSWORD_WINDOW_MS) : null;
  if (entry && entry.count > PASSWORD_ATTEMPTS) {
    res.header("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000))));
    fail(res, 429, t("profile:change_password.too_many_attempts"), "too_many_attempts");
    return false;
  }
  if (!(await verifyPassword(password, user.password))) {
    fail(res, 400, t("profile:change_password.current_password_invalid"), "current_password_invalid");
    return false;
  }
  await store?.reset(key);
  return true;
}

/** Largest avatar accepted by POST /profile/avatar (decoded bytes). */
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** Accepted avatar types: the content type, its file extension and its magic bytes. */
const AVATAR_TYPES: Record<string, { ext: string; matches: (b: Buffer) => boolean }> = {
  "image/png": {
    ext: "png",
    matches: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  "image/jpeg": {
    ext: "jpg",
    matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  "image/webp": {
    ext: "webp",
    matches: (b) =>
      b.subarray(0, 4).toString("latin1") === "RIFF" &&
      b.subarray(8, 12).toString("latin1") === "WEBP",
  },
  "image/gif": {
    ext: "gif",
    matches: (b) => b.subarray(0, 4).toString("latin1") === "GIF8",
  },
};

/** How long an avatar receipt is accepted: long enough for a long edit session. */
const AVATAR_RECEIPT_TTL_SECONDS = 24 * 60 * 60;

/** What an avatar receipt signs. Core's upload receipts start with 'upload-receipt'. */
function avatarReceiptPayload(userId: string, bucket: string, key: string, expires: number): string {
  return ["profile-avatar", userId, bucket, key, String(expires)].join("\n");
}

/**
 * A receipt for a file POST /profile/avatar stored (type and size checked) for this user.
 * Core's upload receipt can't be used for this: the global POST /media/upload issues the
 * same one for any file it stores.
 */
function issueAvatarReceipt(
  signer: MediaSigner,
  input: { userId: string | number; bucket: string; key: string },
): string {
  const expires = Math.floor(Date.now() / 1000) + AVATAR_RECEIPT_TTL_SECONDS;
  return `${expires}.${signer.sign(avatarReceiptPayload(String(input.userId), input.bucket, input.key, expires))}`;
}

/** Check an avatar receipt for this user, bucket and key. */
function verifyAvatarReceipt(
  signer: MediaSigner,
  receipt: unknown,
  input: { userId: string | number; bucket: string; key: string },
): boolean {
  if (typeof receipt !== "string") return false;
  const dot = receipt.indexOf(".");
  if (dot <= 0) return false;
  const expires = Number(receipt.slice(0, dot));
  if (!Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000)) return false;
  return signer.verify(
    avatarReceiptPayload(String(input.userId), input.bucket, input.key, expires),
    receipt.slice(dot + 1),
  );
}

/** Escape a string for use as a literal inside a regular expression. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Users whose email equals `email` (lowercased) in any letter case. Emails are stored
 * lowercased now, but rows written before (or by other code) may keep their case, and
 * PostgreSQL, SQLite and MongoDB compare text case-sensitively.
 */
async function findEmailOwners(em: any, entity: any, email: string): Promise<any[]> {
  if (getProfileConfig().driver === "mongo") {
    const owner = await em.findOne(entity, { email: new RegExp(`^${escapeRegex(email)}$`, "i") } as any);
    return owner ? [owner] : [];
  }
  const meta = em.getMetadata().get(getProfileConfig().userEntity as any);
  const column = meta?.properties?.email?.fieldNames?.[0] ?? "email";
  return em
    .createQueryBuilder(entity, "u")
    .where("lower(??) = ?", [`u.${column}`, email])
    .limit(2)
    .getResult();
}

/** The signed-in user's entity row, looked up by the entity's own primary key type. */
async function findCurrentUser(req: KratosRequest): Promise<{ em: any; user: any; entity: any }> {
  const { userEntity } = getProfileConfig();
  const em = req.panel!.getEm();
  // MikroORM 7 no longer accepts string entity names; resolve the configured
  // name to its entity reference via the metadata store (keyed by name).
  const entity = em.getMetadata().get(userEntity as any).class;
  const user = await em.findOne(entity, primaryKeyWhere(em, entity, req.authUser!.id) as any);
  return { em, user, entity };
}

/** The profile as the client sees it: allow-listed fields, avatar URL resolved. */
async function toProfile(req: KratosRequest, user: any): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  for (const field of PROFILE_FIELDS) {
    if (user[field] !== undefined) data[field] = user[field];
  }
  if (user.profileMediaImage && req.resolveMediaUrl) {
    data.profileMediaImage = {
      key: user.profileMediaImage.key,
      bucket: user.profileMediaImage.bucket,
      url: await req.resolveMediaUrl(user.profileMediaImage),
    };
  }
  return data;
}

export async function viewProfile(req: KratosRequest, res: KratosReply): Promise<void> {
  if (!req.authUser?.id) {
    fail(res, 401, t("profile:unauthorized"), "unauthorized");
    return;
  }

  const { user } = await findCurrentUser(req);
  if (!user) {
    fail(res, 404, t("profile:view_profile.user_not_found"), "user_not_found");
    return;
  }

  res.json({ success: true, data: await toProfile(req, user) });
}

/**
 * Upload a new avatar for the signed-in user (not saved on the profile yet). Runs the
 * panel's media hooks and upload access check (`req.uploadMedia`); answers the stored
 * `{ key, bucket, url, receipt }`. The receipt is what lets /profile/update accept it.
 */
export async function uploadAvatar(req: KratosRequest, res: KratosReply): Promise<void> {
  if (!req.authUser?.id) {
    fail(res, 401, t("profile:unauthorized"), "unauthorized");
    return;
  }

  const { file, contentType } = (req.body ?? {}) as { file?: unknown; contentType?: unknown };
  // Own keys only: "constructor" or "toString" must not find Object.prototype members
  const type =
    typeof contentType === "string" && Object.prototype.hasOwnProperty.call(AVATAR_TYPES, contentType)
      ? AVATAR_TYPES[contentType]
      : undefined;
  if (typeof file !== "string" || !type) {
    fail(res, 400, t("profile:validation.image_required"), "image_required");
    return;
  }

  const buffer = Buffer.from(file, "base64");
  if (buffer.length > AVATAR_MAX_BYTES) {
    fail(res, 413, t("profile:validation.image_too_large"), "image_too_large");
    return;
  }
  // The content type comes from the browser: the bytes must agree with it
  if (buffer.length === 0 || !type.matches(buffer)) {
    fail(res, 400, t("profile:validation.image_required"), "image_required");
    return;
  }

  const stored = await req.uploadMedia!(buffer, {
    path: "avatars",
    // Our own name: the extension follows the checked type, not the browser's file name
    filename: `avatar.${type.ext}`,
    contentType: contentType as string,
    resourceSlug: "profile",
    fieldName: "profileMediaImage",
    isArray: false,
  });

  // The media route's receipt also comes from POST /media/upload, which skips the checks
  // above: answer our own, which only this route issues and /profile/update accepts
  res.json({
    success: true,
    data: {
      key: stored.key,
      bucket: stored.bucket,
      url: stored.url,
      receipt: issueAvatarReceipt(req.panel!.getMediaSigner(), { userId: req.authUser.id, bucket: stored.bucket, key: stored.key }),
    },
  });
}

export async function updateProfile(req: KratosRequest, res: KratosReply): Promise<void> {
  const userId = req.authUser?.id;
  if (!userId) {
    fail(res, 401, t("profile:unauthorized"), "unauthorized");
    return;
  }

  const body = (req.body ?? {}) as Record<string, any>;
  const { em, user, entity } = await findCurrentUser(req);
  if (!user) {
    fail(res, 404, t("profile:update_profile.user_not_found"), "user_not_found");
    return;
  }

  const updateData: Record<string, unknown> = {};
  for (const field of EDITABLE_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    // Text or null only: an object here would reach the ORM as a value or an operator
    if ((value !== null && typeof value !== "string") || (typeof value === "string" && value.length > MAX_FIELD_LENGTH)) {
      fail(res, 400, t("profile:update_profile.invalid_field", { field }), "invalid_field");
      return;
    }
    updateData[field] = value;
  }

  // The email is the sign-in name: stored lowercased (core looks it up lowercased), and
  // changing it needs the current password, like changing the password does
  if (body.email !== undefined) {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      fail(res, 400, t("profile:validation.email_invalid"), "email_invalid");
      return;
    }
    const currentEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
    if (email !== currentEmail) {
      const currentPassword = body.currentPassword;
      if (typeof currentPassword !== "string" || !currentPassword) {
        fail(res, 400, t("profile:update_profile.email_needs_password"), "email_needs_password");
        return;
      }
      if (!(await checkCurrentPassword(req, res, user, currentPassword))) return;
      const owners = await findEmailOwners(em, entity, email);
      if (owners.some(owner => String(owner.id) !== String(user.id))) {
        fail(res, 409, t("profile:update_profile.email_taken"), "email_taken");
        return;
      }
    }
    if (email !== user.email) updateData.email = email;
  }

  // The avatar: null removes it; the current one is kept as is; a new one must come
  // from POST /profile/avatar by this user (its signed receipt), never an arbitrary key
  // and never a file from the global media upload route.
  const image = body.profileMediaImage;
  if (image === null) {
    updateData.profileMediaImage = null;
  } else if (image !== undefined) {
    const key = typeof image === "string" ? image : image?.key;
    const current = user.profileMediaImage;
    const unchanged = current && key === current.key && (!image?.bucket || image.bucket === current.bucket);
    if (!unchanged) {
      const bucket = typeof image?.bucket === "string" ? image.bucket : undefined;
      const valid =
        typeof key === "string" &&
        bucket !== undefined &&
        verifyAvatarReceipt(req.panel!.getMediaSigner(), image?.receipt, { userId, bucket, key });
      if (!valid) {
        fail(res, 400, t("profile:update_profile.invalid_image"), "invalid_image");
        return;
      }
      updateData.profileMediaImage = await req.formatMediaKey!(key, bucket);
    }
  }

  em.assign(user, updateData);
  try {
    await em.flush();
  } catch (error) {
    // Another account took the address between the check and the save
    if ((error as Error)?.name === "UniqueConstraintViolationException") {
      fail(res, 409, t("profile:update_profile.email_taken"), "email_taken");
      return;
    }
    throw error;
  }

  res.json({
    success: true,
    message: t("profile:update_profile.profile_updated_successfully"),
    data: await toProfile(req, user),
  });
}

export async function changePassword(req: KratosRequest, res: KratosReply): Promise<void> {
  if (!req.authUser?.id) {
    fail(res, 401, t("profile:unauthorized"), "unauthorized");
    return;
  }

  const { currentPassword, newPassword, confirmPassword } = (req.body ?? {}) as Record<string, unknown>;
  if (
    typeof currentPassword !== "string" ||
    typeof newPassword !== "string" ||
    typeof confirmPassword !== "string" ||
    !currentPassword ||
    !newPassword ||
    !confirmPassword
  ) {
    fail(res, 400, t("profile:change_password.all_fields_required"), "all_fields_required");
    return;
  }
  if (newPassword !== confirmPassword) {
    fail(res, 400, t("profile:change_password.password_mismatch"), "password_mismatch");
    return;
  }
  if (newPassword.length < 8) {
    fail(res, 400, t("profile:change_password.password_too_short"), "password_too_short");
    return;
  }
  // bcrypt reads only the first 72 bytes: a longer password would be silently cut
  if (Buffer.byteLength(newPassword, "utf8") > 72) {
    fail(res, 400, t("profile:change_password.password_too_long"), "password_too_long");
    return;
  }

  const { em, user } = await findCurrentUser(req);
  if (!user) {
    fail(res, 404, t("profile:change_password.user_not_found"), "user_not_found");
    return;
  }

  // A signed-in session alone (a borrowed laptop, a stolen token) cannot change the password
  if (!(await checkCurrentPassword(req, res, user, currentPassword))) return;

  user.password = await hashPassword(newPassword);
  await em.flush();

  // End the other sessions (a stolen refresh token stops working) and keep this one
  const auth = req.panel?.getAuthManager?.();
  if (auth?.hasSessionVersions()) {
    await auth.revokeSessions(String(user.id));
    await auth.renewSession(res, req.authUser!);
  }

  res.json({
    success: true,
    message: t("profile:change_password.password_updated_successfully"),
  });
}
