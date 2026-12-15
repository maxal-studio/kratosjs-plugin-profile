# Changelog

## 4.0.0

For KratosJs 4 (`@maxal_studio/kratosjs` `^4.0.0`). For KratosJs 3, stay on `3.x`.

### Action needed

- Upgrade `@maxal_studio/kratosjs` and `@maxal_studio/kratosjs-react` to `^4.0.0` together with this plugin.
- Changing the password now needs the current password: clients calling `POST /profile/change-password` must send `currentPassword`.
- Avatars upload to the plugin's own `POST /profile/avatar` route. If your app restricts uploads with `registerMediaUploadAccessCheckHook`, allow `resourceSlug: 'profile'` with `fieldName: 'profileMediaImage'`.
- Changing the email through `POST /profile/update` needs `currentPassword` (the bundled page asks for it). Clients that change emails must send it.
- `POST /profile/update` only accepts a new avatar with the receipt from `POST /profile/avatar` (the bundled page does this). A bare storage key is refused with `400`, unless it is the avatar the user already has.

### Security

- Wrong current passwords are limited to 5 per user in 15 minutes (`429`), so a stolen session can't guess the password.
- With session versions configured in core, a password change ends the user's other sessions.
- The profile routes answer only `id`, `firstname`, `lastname`, `email`, `phone` and `profileMediaImage` (plus `name` when present). Before, they returned the whole user row, password hash included.
- `POST /profile/update` writes only those fields, as strings (or `null`) up to 255 characters: an object can no longer reach the ORM.
- Changing the email needs the current password, as changing the password does: a signed-in session alone (a borrowed laptop, a stolen token) can't take over the sign-in name. An address another user has answers `409` (also when the database refuses a duplicate, instead of a `500`).
- The current password is checked before a new one is set. New passwords must be 8 to 72 bytes (bcrypt ignores what follows byte 72).
- An avatar must be an upload by the same user through `POST /profile/avatar`. Before, any storage key could be set, pointing a profile at another user's private file.
- Avatar uploads accept PNG, JPEG, WebP and GIF up to 5 MB, checked by content (SVG is refused), and get a server-chosen name.

### Fixed

- Emails are stored trimmed and lowercased and must look like an address. Before, `Ada@Example.com` was stored as typed, and sign-in (which looks emails up lowercased) no longer found the user.
- UUID and other string user ids work: the user is looked up with the entity's own key type (`primaryKeyWhere` from KratosJs) instead of `Number(id)`.
- Avatars go through `req.uploadMedia()`, so the panel's media hooks (for example the logging plugin) and upload access check run.

### Changed

- The `/profile/*` routes answer errors in the panel's error shape: `{ message, code,
  requestId }` (`all_fields_required`, `current_password_invalid`, `user_not_found`,
  `email_taken`, `image_too_large`, `too_many_attempts`, …), through
  `panel.http({ formatError })`. `error` stays as a copy of `message` for older clients.
- Passwords are hashed with KratosJs's `hashPassword`/`verifyPassword` (bcryptjs). The native `bcrypt` dependency is gone; existing hashes keep working.

### Added

- Tests for the profile, password and avatar routes.
