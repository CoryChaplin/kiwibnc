/**
 * The account-level KiwiIRC settings (user_settings), shared by every client of an account.
 *
 * A client sends what it changed, not the whole blob: a client left open with an old copy would
 * otherwise wipe, with its next change, what another one set meanwhile. A change is
 *   { set: [[path, value], ...], unset: [path, ...] }
 * where a path is the list of keys down to a leaf (arrays are leaves). Unsets are applied first,
 * so a leaf can become an object in the same change.
 *
 * Each write moves the account's revision and tells the account's other Kiwi clients, which read
 * the settings again (`BOUNCER clientconfig <rev>`, on the bouncer capability).
 */

const MAX_DEPTH = 8;
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

function isPlainObject(val) {
    return !!val && typeof val === 'object' && !Array.isArray(val);
}

function validPath(path) {
    return Array.isArray(path) &&
        path.length > 0 &&
        path.length <= MAX_DEPTH &&
        path.every((key) => typeof key === 'string' && key !== '' && FORBIDDEN_KEYS.indexOf(key) === -1);
}

// The change, checked; null when it is malformed.
function parseChange(body) {
    if (!isPlainObject(body)) {
        return null;
    }
    let set = body.set === undefined ? [] : body.set;
    let unset = body.unset === undefined ? [] : body.unset;
    if (!Array.isArray(set) || !Array.isArray(unset)) {
        return null;
    }
    let setOk = set.every((entry) => Array.isArray(entry) && entry.length === 2 && validPath(entry[0]));
    if (!setOk || !unset.every(validPath)) {
        return null;
    }
    return { set, unset };
}

function unsetPath(obj, path) {
    let parent = obj;
    for (let i = 0; i < path.length - 1; i++) {
        if (!isPlainObject(parent[path[i]])) {
            return;
        }
        parent = parent[path[i]];
    }
    delete parent[path[path.length - 1]];
}

function setPath(obj, path, value) {
    let parent = obj;
    for (let i = 0; i < path.length - 1; i++) {
        if (!isPlainObject(parent[path[i]])) {
            parent[path[i]] = {};
        }
        parent = parent[path[i]];
    }
    parent[path[path.length - 1]] = value;
}

// A new object: `settings` with the change applied. `settings` is not touched.
function applyChange(settings, change) {
    let next = isPlainObject(settings) ? JSON.parse(JSON.stringify(settings)) : {};
    change.unset.forEach((path) => unsetPath(next, path));
    change.set.forEach(([path, value]) => setPath(next, path, value));
    return next;
}

function parseStored(raw) {
    if (!raw) {
        return {};
    }
    try {
        let parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : {};
    } catch (err) {
        // Stored value is corrupt: start again from an empty object
        return {};
    }
}

// The revision of each account's settings, in memory. Taken from the clock so that a revision
// given before a restart is never given again.
let revisions = new Map();

function revisionOf(userId) {
    return revisions.get(userId) || 0;
}

function bumpRevision(userId) {
    let rev = Math.max(Date.now(), revisionOf(userId) + 1);
    revisions.set(userId, rev);
    return rev;
}

// One write at a time per account: a merge reads, then writes.
let queues = new Map();

function serialise(userId, fn) {
    let previous = queues.get(userId) || Promise.resolve();
    let run = previous.then(fn, fn);
    let tail = run.catch(() => {});
    queues.set(userId, tail);
    tail.then(() => {
        if (queues.get(userId) === tail) {
            queues.delete(userId);
        }
    });
    return run;
}

// Tell the account's Kiwi clients (bouncer capability) that its settings moved.
function notifyClients(cons, userId, rev) {
    if (!cons) {
        return;
    }
    cons.findAllUsersClients(userId).forEach((client) => {
        if (client.state.caps.has('bouncer')) {
            client.writeMsg('BOUNCER', 'clientconfig', String(rev));
        }
    });
}

module.exports = {
    parseChange,
    applyChange,
    parseStored,
    revisionOf,
    bumpRevision,
    serialise,
    notifyClients,
};
