# @maxal_studio/kratosjs-plugin-profile

Adds a **Profile** page to a KratosJs admin panel where the logged-in user can edit
their own details (name, email, phone, avatar), change their password, see where they are
signed in, revoke their access tokens and connect or disconnect sign-in accounts (OAuth). Works on
both MongoDB and SQL, with numeric or string (UUID) user ids.

![Profile Details](./images/profile_1.png)

![Security](./images/profile_2.png)

## Install

```bash
npm install @maxal_studio/kratosjs-plugin-profile
```

Version 5 needs `@maxal_studio/kratosjs` and `@maxal_studio/kratosjs-react` `^5.0.0`. For
KratosJs 4, install `@maxal_studio/kratosjs-plugin-profile@4`.

## Register

**Server** (`src/index.ts`):

```ts
import { ProfilePlugin } from "@maxal_studio/kratosjs-plugin-profile";

Panel.make("admin")
  // ...
  .plugins([new ProfilePlugin()]); // uses the 'User' entity by default
```

If your user entity isn't named `User`:

```ts
new ProfilePlugin({ userEntity: "Account" });
```

**Client:** nothing to do in an app scaffolded by the KratosJs CLI: the plugin declares its
client in `package.json`, and the admin entry's `virtual:kratos-client` import bundles it. If
your admin entry (`src/admin/main.tsx`) lists plugins by hand, add it there:

```ts
import profile from "@maxal_studio/kratosjs-plugin-profile/client";

mountAdminPanel({ plugins: [profile] });
```

## Fields

The user entity needs `firstname`, `email` and `password`; `lastname`, `phone` and
`profileMediaImage` (a media field) are optional. The page reads and writes only `firstname`,
`lastname`, `email`, `phone` and `profileMediaImage`; nothing else on the user (the password
hash, a role) is sent to the browser or can be changed from the page.

Changing the email (the sign-in name) needs the current password, like changing the password:
the bundled page shows a password field when the email changes (`currentPassword` in the
`POST /profile/update` body). A user with no password (OAuth sign-in only) instead needs a
recent sign-in or confirmation (core's fresh-auth action `'email.change'`). Emails are stored trimmed and lowercased (core's sign-in looks
them up lowercased), must look like an address, and must not belong to another user in any
letter case (`409`; rows saved before with their case still count). The email must be a
string: `""` or `null` answers `400` (`email_invalid`). The other text fields accept a string
or `null`, up to 255 characters; a number or an object answers `400` (`invalid_field`).

## Password checks and sessions

A password change needs the current password (`currentPassword`) or, without it, a recent
sign-in or confirmation (core's fresh-auth action `'password.change'`, 5 minutes by default:
`403 fresh_auth_required`, and the admin panel asks the user to confirm). A user with no
password yet (OAuth only) sets one that way; the page hides the current-password field for
them.

Wrong current passwords (on a password or email change) count on core's per-user `password`
factor budget, the one sign-in and `POST /auth/confirm` use (`auth({ factorAttempts })`,
default 10 in 15 minutes): when it is spent, the routes answer `429` with `Retry-After`, even
for the right password. Each attempt is counted before the password is checked (core's
`factors.reserve()`, one atomic count), so of many requests sent at once at most the budget's
worth are checked.

After a password change, this session gets a new id (core's `rotateSession`), and **every
other session of the user ends, and every personal access token of the user is revoked**
(core's `revokeOtherSessions(req, { tokens: true })`: this session is the one whose id the
request presented, never matched by time; one `session_revoked` auth event with the counts).
The answer says how many: `data: { sessionsEnded, tokensRevoked, signedOut }` (`sessionsEnded`
counts this session's own id from before the change too). With core's session cache on
(`auth({ cacheMs })`) the ended sessions stop at once on this instance (core drops the user's
cache entries) and on other instances within `cacheMs`. If another request renewed this
session's id a moment before (core's `409 session_rotated`, or `rotateSession` could not give it
a new id), this one can't be told apart from its successor: every session and token of the user
ends, this one too, and the answer has `signedOut: true` (the profile page reloads, to the
sign-in). The new password is saved either way: sign in with it. **Sign out other sessions**
(`POST /profile/sessions/revoke-others`) ends the other sessions the same way, keeps the
tokens, and answers `{ sessions, signedOut: false }` (or that `409`: try again).

The **Security** tab lists the user's sessions (device, IP, last activity; this one marked, by
its sign-in time: two sign-ins in the same millisecond mark neither) and
tokens, with **Sign out other sessions** and **Revoke** per token; and, when the panel offers
OAuth sign-in, the linked accounts with Connect and Disconnect (core's `/auth/identities`
routes, which need a recent confirmation).

## Routes

All under the panel's API base path, signed-in users only:

| Route                          | Does                                                                     |
| ------------------------------ | ------------------------------------------------------------------------ |
| `GET /profile`                 | The signed-in user's profile                                             |
| `POST /profile/update`         | Saves the editable fields and the avatar (`currentPassword` for a new email) |
| `POST /profile/change-password`| `newPassword`, `confirmPassword` (8–72 bytes), and `currentPassword` or fresh auth |
| `POST /profile/avatar`         | Stores a new avatar (`{ file: base64, contentType }`), answers a receipt |
| `GET /profile/sessions`        | `{ sessions, tokens }`: the user's sessions (no ids) and tokens         |
| `POST /profile/sessions/revoke-others` | Ends the user's other sessions                                   |
| `POST /profile/tokens/:id/revoke` | Revokes one of the user's tokens (`404` for any other)               |

The routes take JSON bodies only (core answers `415` to a form post).

## Avatars

`POST /profile/avatar` accepts PNG, JPEG, WebP and GIF up to 5 MB (the bytes must match the
type; SVG is refused) and stores the file under `avatars/` with the panel's media adapter
through `req.uploadMedia()`. The panel's media hooks run, and so does its upload access
check (`registerMediaUploadAccessCheckHook`) with `resourceSlug: 'profile'` and
`fieldName: 'profileMediaImage'`; allow that pair if your app restricts uploads.

The answer is `{ key, bucket, url, receipt }`. The receipt is the plugin's own, signed for
this user, bucket and key (24 hours). `POST /profile/update` only accepts a new avatar with
it, so a profile can never point at another file in the bucket, and a file stored through
the panel's global `/media/upload` route (whose receipts skip the checks above) is refused.
The plugin does not use that route. The receipt is not core's upload receipt: the media
delete routes don't accept it.

Profiles answer `profileMediaImage` as `{ key, bucket, url }` only.

## License

[MIT](./LICENSE)
