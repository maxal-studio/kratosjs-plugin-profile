# Changelog

## 5.0.0

For KratosJs 5 (`@maxal_studio/kratosjs` and `@maxal_studio/kratosjs-react` `^5.0.0`). For
KratosJs 4, stay on `4.x`.

### Action needed

- Upgrade `@maxal_studio/kratosjs` and `@maxal_studio/kratosjs-react` to `^5.0.0` together with
  this plugin.
- **A password change ends the user's other sessions and revokes their tokens.** 4.x called
  `getAuthManager().revokeSessions()`, which KratosJs 5 does not have, so under 5.0 a 4.x
  plugin silently ended nothing. Scripts that change a password through
  `POST /profile/change-password` with a personal access token lose that token.
- **The current password counts on core's `password` factor budget** (`auth({ factorAttempts })`,
  default 10 per 15 minutes, shared with sign-in and `POST /auth/confirm`). The plugin's own
  limit (5 per 15 minutes in the rate-limit store) is gone.
- `POST /profile/change-password` without `currentPassword` needs fresh auth
  (`'password.change'`) instead of answering `400`; an email change by a user without a
  password needs `'email.change'`.

### Added

- `GET /profile/sessions`, `POST /profile/sessions/revoke-others`, `POST /profile/tokens/:id/revoke`
  and the Security tab's sessions, tokens and linked accounts (core's `/auth/identities`).
- `hasPassword` in `GET /profile`.

### Fixed

- With core's session cache on (`auth({ cacheMs })`), the sessions a password change or "Sign
  out other sessions" ended kept working on this instance until their cache entry expired.
- Other sessions end through core's `revokeOtherSessions(req)`, by this session's id: two
  sessions signed in in the same millisecond are told apart (before, every session ended), and
  a session whose id another request had just renewed no longer keeps that successor alive (a
  password change then ends every session, `signedOut: true`; also when `rotateSession`
  could not give this session a new id because another request renewed it first, which before
  ended the successor, left the old id alive in its grace and answered `signedOut: false`). The tokens a password change
  revokes are reported in one `session_revoked` event (no `token_revoked` per token).
- The current password is checked after reserving an attempt on core's budget
  (`factors.reserve()`): with `blocked` then `failed`, parallel wrong guesses could each be
  checked before the first was counted.
- The profile page's width, loading height and the avatar's remove link used Tailwind classes
  the panel's stylesheet does not have (`max-w-3xl`, `min-h-[320px]`, `hover:text-danger`); a
  test now checks every client class against `@maxal_studio/kratosjs-react/styles.css`.

## 4.0.0

For KratosJs 4 (`@maxal_studio/kratosjs` `^4.0.0`). For KratosJs 3, stay on `3.x`.

### License

- MIT (was ISC), with a `LICENSE` file in the package.

### Action needed

- Upgrade `@maxal_studio/kratosjs` and `@maxal_studio/kratosjs-react` to `^4.0.0` together with this plugin.
- Changing the password now needs the current password: clients calling `POST /profile/change-password` must send `currentPassword`.
- Avatars upload to the plugin's own `POST /profile/avatar` route. If your app restricts uploads with `registerMediaUploadAccessCheckHook`, allow `resourceSlug: 'profile'` with `fieldName: 'profileMediaImage'`.
- Changing the email through `POST /profile/update` needs `currentPassword` (the bundled page asks for it). Clients that change emails must send it.
- `POST /profile/update` only accepts a new avatar with the receipt from `POST /profile/avatar` (the bundled page does this). A bare storage key, or a file uploaded through the global `POST /media/upload` with its receipt, is refused with `400`, unless it is the avatar the user already has.
- `POST /profile/update` with `email: ""` or `email: null` now answers `400` (`email_invalid`), and a non-string `firstname`, `lastname` or `phone` (a number such as `phone: 5551234`, an object) answers `400` (`invalid_field`). Before, these were saved. Send text (or `null` for the fields other than the email).
- `profileMediaImage` in profile answers is now only `{ key, bucket, url }`. Before, it carried every property stored on the media value. Read other properties from the user entity on the server.

### Security

- Wrong current passwords are limited to 5 per user in 15 minutes (`429`), so a stolen session can't guess the password. Each attempt is counted before the password is checked, so parallel requests can't have more than 5 guesses checked.
- With session versions configured in core, a password change ends the user's other sessions.
- The profile routes answer only `id`, `firstname`, `lastname`, `email`, `phone` and `profileMediaImage` (plus `name` when present). Before, they returned the whole user row, password hash included.
- `POST /profile/update` writes only those fields, as strings (or `null`) up to 255 characters: an object can no longer reach the ORM.
- Changing the email needs the current password, as changing the password does: a signed-in session alone (a borrowed laptop, a stolen token) can't take over the sign-in name. An address another user has answers `409` (also when the database refuses a duplicate, instead of a `500`).
- The current password is checked before a new one is set. New passwords must be 8 to 72 bytes (bcrypt ignores what follows byte 72).
- An avatar must be an upload by the same user through `POST /profile/avatar`: the route answers its own signed receipt, and `POST /profile/update` accepts no other (core's upload receipt from the global `POST /media/upload`, which skips the avatar checks, is refused). Before, any storage key could be set, pointing a profile at another user's private file.
- Avatar uploads accept PNG, JPEG, WebP and GIF up to 5 MB, checked by content (SVG is refused), and get a server-chosen name.

### Fixed

- Emails are stored trimmed and lowercased and must look like an address. Before, `Ada@Example.com` was stored as typed, and sign-in (which looks emails up lowercased) no longer found the user.
- An email another user has is found in any letter case (case-sensitive PostgreSQL, SQLite and MongoDB included), so a row saved with its case before 4.0 still answers `409`.
- `POST /profile/avatar` with a `contentType` such as `constructor` or `toString` answers `400` instead of a `500`.
- UUID and other string user ids work: the user is looked up with the entity's own key type (`primaryKeyWhere` from KratosJs) instead of `Number(id)`.
- Avatars go through `req.uploadMedia()`, so the panel's media hooks (for example the logging plugin) and upload access check run.

### Changed

- The `/profile/*` routes answer errors in the panel's error shape: `{ message, code,
  requestId }` (`all_fields_required`, `current_password_invalid`, `user_not_found`,
  `email_taken`, `image_too_large`, `too_many_attempts`, …), through
  `panel.http({ formatError })`. `error` stays as a copy of `message` for older clients.
- The `receipt` in the `POST /profile/avatar` answer is the plugin's own avatar receipt, not core's upload receipt: the media delete routes don't accept it.
- Passwords are hashed with KratosJs's `hashPassword`/`verifyPassword` (bcryptjs). The native `bcrypt` dependency is gone; existing hashes keep working.

### Added

- Tests for the profile, password and avatar routes.
