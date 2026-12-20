'use strict';

const Crypt = require('../../src/libs/crypt');

const KEY = '0123456789abcdef0123456789abcdef';

// The attack the old tokens allowed: AES-CBC without integrity lets whoever holds a token whose
// first block they know rewrite the IV to change that block, eg. "userid=67" -> "userid=1".
function flipFirstBlock(token, knownPlain, wantedPlain) {
    const pad = (s) => {
        const n = 16 - (Buffer.byteLength(s) % 16);
        return Buffer.concat([Buffer.from(s), Buffer.alloc(n, n)]);
    };
    const parts = token.split(':');
    const iv = Buffer.from(parts[0], 'hex');
    const known = pad(knownPlain);
    const wanted = pad(wantedPlain);
    for (let i = 0; i < 16; i++) {
        iv[i] = iv[i] ^ known[i] ^ wanted[i];
    }
    parts[0] = iv.toString('hex');
    return parts.join(':');
}

describe('Crypt.seal / unseal', () => {
    const crypt = new Crypt(KEY);

    it('round-trips', () => {
        expect(crypt.unseal(crypt.seal('userid=67'))).toBe('userid=67');
    });

    it('shows the old unsealed tokens were forgeable', () => {
        const forged = flipFirstBlock(crypt.encrypt('userid=67'), 'userid=67', 'admin:userid=1');
        expect(crypt.decrypt(forged)).toBe('admin:userid=1');
    });

    it('rejects the same forgery on a sealed token', () => {
        const forged = flipFirstBlock(crypt.seal('userid=67'), 'userid=67', 'admin:userid=1');
        expect(crypt.unseal(forged)).toBe('');
    });

    it('rejects old unsealed tokens, garbage and a token sealed with another key', () => {
        expect(crypt.unseal(crypt.encrypt('userid=67'))).toBe('');
        expect(crypt.unseal('nope')).toBe('');
        expect(crypt.unseal(undefined)).toBe('');
        expect(crypt.unseal(new Crypt('fedcba9876543210fedcba9876543210').seal('userid=67'))).toBe('');
    });
});

describe('webchat admin API auth', () => {
    const { makeAdminAuth, ADMIN_TOKEN_PREFIX } = require('../../src/extensions/webchat/routes_admin');
    const crypt = new Crypt(KEY);
    const users = {
        1: { id: 1, admin: true, locked: false },
        2: { id: 2, admin: true, locked: true },
        67: { id: 67, admin: false, locked: false },
    };
    const app = {
        crypt,
        userDb: { getUserById: jest.fn(async (id) => users[id] || null) },
    };
    const adminAuth = makeAdminAuth(app);

    async function call(token) {
        const ctx = { headers: token ? { 'x-auth': token } : {}, response: {}, state: {} };
        const next = jest.fn();
        await adminAuth(ctx, next);
        return { ctx, next };
    }

    it('lets an admin through and records who', async () => {
        const { ctx, next } = await call(crypt.seal(ADMIN_TOKEN_PREFIX + 1));
        expect(next).toHaveBeenCalled();
        expect(ctx.state.adminUserId).toBe(1);
    });

    it('refuses the clientconfig token every user gets', async () => {
        const { ctx, next } = await call(crypt.seal('userid=67'));
        expect(next).not.toHaveBeenCalled();
        expect(ctx.response.status).toBe(403);
    });

    it('refuses a forged admin token', async () => {
        const forged = flipFirstBlock(crypt.seal('userid=67'), 'userid=67', ADMIN_TOKEN_PREFIX + 1);
        const { next } = await call(forged);
        expect(next).not.toHaveBeenCalled();
    });

    it('refuses an admin token whose user is no longer admin, or is locked', async () => {
        expect((await call(crypt.seal(ADMIN_TOKEN_PREFIX + 67))).next).not.toHaveBeenCalled();
        expect((await call(crypt.seal(ADMIN_TOKEN_PREFIX + 2))).next).not.toHaveBeenCalled();
        expect((await call(crypt.seal(ADMIN_TOKEN_PREFIX + 999))).next).not.toHaveBeenCalled();
    });

    it('refuses old unsealed tokens and a missing header', async () => {
        expect((await call(crypt.encrypt('userid=1'))).next).not.toHaveBeenCalled();
        expect((await call(null)).ctx.response.status).toBe(403);
    });
});

describe('internals auth', () => {
    const { makeInternalsAuth, parseBasicAuth, hostAllowed } = require('../../src/extensions/internals');

    beforeEach(() => {
        global.l = { info: jest.fn(), error: jest.fn() };
    });
    afterEach(() => {
        delete global.l;
    });

    const accounts = {
        admin: { password: 'pw:with:colons', user: { id: 1, admin: true } },
        bob: { password: 'bobpw', user: { id: 67, admin: false } },
    };

    function makeApp(allowedHosts) {
        return {
            conf: { get: jest.fn((key, def) => (key === 'webserver.internals_allowed_hosts' && allowedHosts) || def) },
            userDb: {
                authUser: jest.fn(async (username, password) => {
                    const acc = accounts[username];
                    return acc && acc.password === password ? acc.user : null;
                }),
            },
        };
    }

    function basic(username, password) {
        return 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    }

    async function call(app, authorization, ip = '198.51.100.7') {
        const headers = authorization ? { authorization } : {};
        const ctx = { headers, ip, response: {}, set: jest.fn() };
        const next = jest.fn();
        await makeInternalsAuth(app)(ctx, next);
        return { ctx, next };
    }

    it('asks for credentials when none are given', async () => {
        const { ctx, next } = await call(makeApp(), null);
        expect(next).not.toHaveBeenCalled();
        expect(ctx.response.status).toBe(401);
        expect(ctx.set).toHaveBeenCalledWith('WWW-Authenticate', expect.stringContaining('Basic'));
    });

    it('lets an admin through, with a password containing colons', async () => {
        const { next } = await call(makeApp(), basic('admin', 'pw:with:colons'));
        expect(next).toHaveBeenCalled();
    });

    it('refuses a valid account that is not admin, and a wrong password', async () => {
        expect((await call(makeApp(), basic('bob', 'bobpw'))).ctx.response.status).toBe(401);
        expect((await call(makeApp(), basic('admin', 'wrong'))).ctx.response.status).toBe(401);
    });

    it('refuses an address outside internals_allowed_hosts, even for an admin', async () => {
        const app = makeApp(['127.0.0.1/8']);
        const { ctx, next } = await call(app, basic('admin', 'pw:with:colons'), '198.51.100.7');
        expect(next).not.toHaveBeenCalled();
        expect(ctx.response.status).toBe(403);
        expect(app.userDb.authUser).not.toHaveBeenCalled();
        expect((await call(app, basic('admin', 'pw:with:colons'), '127.0.0.1')).next).toHaveBeenCalled();
    });

    it('parses Basic headers and rejects malformed ones', () => {
        expect(parseBasicAuth(basic('a', 'b:c'))).toEqual({ username: 'a', password: 'b:c' });
        expect(parseBasicAuth('Bearer xyz')).toBeNull();
        expect(parseBasicAuth('Basic ' + Buffer.from('nocolon').toString('base64'))).toBeNull();
        expect(parseBasicAuth(undefined)).toBeNull();
    });

    it('applies no address restriction when internals_allowed_hosts is empty', () => {
        expect(hostAllowed([], '198.51.100.7')).toBe(true);
        expect(hostAllowed(undefined, '198.51.100.7')).toBe(true);
    });
});
