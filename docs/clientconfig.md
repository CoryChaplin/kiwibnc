# Account settings shared by the clients of an account

KiwiIRC keeps its global settings in `user_settings`. Behind KiwiBNC they are stored on the
account, so every client of the account has the same ones, and a change made on one reaches the
others without a reload.

## HTTP — `/api/clientconfig`

Auth: the `x-auth` header carries the `kiwibnc/clientconfig` ISUPPORT token.

| Method | Body | Reply |
|---|---|---|
| `GET` | | `{ settings, rev }` |
| `PATCH` | `{ set: [[path, value], ...], unset: [path, ...] }` | `{ error: false, rev }` |
| `PUT` | `{ settings }`, the whole blob (clients that predate `PATCH`) | `{ error: false, rev }` |

- A path is the list of keys down to a leaf: `['plugin-asl', 'safespace', 'salons']`. Arrays are
  leaves. Unsets are applied before sets. At most 8 keys; `__proto__`, `constructor`, `prototype`
  and empty keys are refused (`invalid_change`).
- `PATCH` merges the change into the stored blob, one write at a time per account. A client sends
  what it changed only: one left open with an old copy never wipes what another set meanwhile.
- `rev` is the account's revision. It lives in memory and is taken from the clock, so a revision
  given before a restart is never given again. The `GET` takes it before reading.
- Limits: `users.max_settings_size` (64 KiB by default) for the merged blob.

## IRC — `BOUNCER clientconfig <rev>`

After each write, every client of the account that has the `bouncer` capability gets
`BOUNCER clientconfig <rev>`, the writer included. KiwiIRC's BOUNCER middleware ignores the
subcommand; the kiwibnc plugin reads it from `irc.raw.BOUNCER`.

## The kiwibnc plugin (`kiwibnc_plugin.html`)

- Reads the settings at each connection (the MOTD); on the first read the BNC's settings win over
  the page's, except for an account with nothing stored yet, whose local settings go up.
- Sends a change as a `PATCH`, 2 s after the last one (debounced), and at `pagehide`.
- Reads again on a `BOUNCER clientconfig` it did not cause, and when the page comes back to the
  foreground (a phone asleep missed the line). What was changed here and not sent yet is kept on
  top of what it reads.

Everything follows the account, except two lists of path prefixes:

| Kind | Prefixes | Behaviour |
|---|---|---|
| Device's own | `buffers.mute_sound` (sound), `plugin-radio.active` (the station playing; it keeps the connection alive on mobile), `buffers.scrollback_size` (messages kept per conversation in the page) | never sent; a value stored on the BNC (by an older client) is ignored; the page keeps its own when the account's settings are applied |
| Seeded | `theme`, `messageLayout`, `buffers.messageLayout`, `useMonospace` | sent like the others; a device takes the account's value while it has none of its own, then keeps its own. A local value counts as synced, so it is not sent back at each read |

The BNC's config replaces either list with `kiwibnc.deviceSettings` or `kiwibnc.seededSettings`
(arrays of prefixes, in the `webchat` section copied into KiwiIRC's config). Per-buffer settings
keep their own sync and are not concerned.

Events for other plugins:

| Event | Direction | When |
|---|---|---|
| `kiwibnc.clientconfig.loaded` | plugin → others | the read asked by a connection is applied (not after a failed read) |
| `kiwibnc.clientconfig.changed` | plugin → others | a later read changed the settings |
| `kiwibnc.clientconfig.flush` | others → plugin | send what changed now, without the debounce |

A plugin emits `flush` only when someone listens (`kiwi.listenerCount('kiwibnc.clientconfig.flush')`):
outside KiwiBNC nobody does.
