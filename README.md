# @maxal_studio/kratosjs-plugin-profile

Adds a **Profile** page to a KratosJs admin panel where the logged-in user can edit
their own details (name, email, phone, avatar) and change their password. Works on
both MongoDB and SQL, with numeric or string (UUID) user ids.

![Profile Details](./images/profile_1.png)

![Security](./images/profile_2.png)

## Install

```bash
npm install @maxal_studio/kratosjs-plugin-profile
```

Version 4 needs `@maxal_studio/kratosjs` `^4.0.0`. For KratosJs 3, install
`@maxal_studio/kratosjs-plugin-profile@3`.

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
`POST /profile/update` body). Emails are stored trimmed and lowercased (core's sign-in looks
them up lowercased), must look like an address, and must not belong to another user in any
letter case (`409`; rows saved before with their case still count). The email must be a
string: `""` or `null` answers `400` (`email_invalid`). The other text fields accept a string
or `null`, up to 255 characters; a number or an object answers `400` (`invalid_field`).

## Password checks and sessions

Wrong current passwords (on a password or email change) are counted per user: after 5 in
15 minutes the routes answer `429` with `Retry-After`. Each attempt is counted before the
password is checked (the count is cleared when it is right), so parallel requests can't get
more than 5 guesses checked. Counts live in the panel's rate-limit store
(`panel.http({ rateLimitStore })`), shared with core's sign-in limits.

When the panel keeps session versions (`auth({ userFields: { sessionVersion: 'tokenVersion' } })`),
a password change ends every other session of the user and keeps the current browser signed
in with fresh tokens.

## Routes

All under the panel's API base path, signed-in users only:

| Route                          | Does                                                                     |
| ------------------------------ | ------------------------------------------------------------------------ |
| `GET /profile`                 | The signed-in user's profile                                             |
| `POST /profile/update`         | Saves the editable fields and the avatar (`currentPassword` for a new email) |
| `POST /profile/change-password`| Needs `currentPassword`, `newPassword`, `confirmPassword` (8–72 bytes)   |
| `POST /profile/avatar`         | Stores a new avatar (`{ file: base64, contentType }`), answers a receipt |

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
