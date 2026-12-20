const clientConfig = require('../../src/extensions/webchat/clientconfig');

describe('extensions/webchat/clientconfig.js', () => {
    it('merges a change into the stored settings without touching other keys', () => {
        const stored = { buffers: { block_pms: true }, 'plugin-asl': { safespace: { salons: true } } };
        const change = clientConfig.parseChange({
            set: [[['plugin-asl', 'safespace', 'sexuel'], 'toujours']],
            unset: [['plugin-asl', 'safespace', 'salons']],
        });
        const merged = clientConfig.applyChange(stored, change);

        expect(merged).toEqual({ buffers: { block_pms: true }, 'plugin-asl': { safespace: { sexuel: 'toujours' } } });
        expect(stored['plugin-asl'].safespace.salons).toBe(true);
    });

    it('keeps a change made elsewhere when an older client writes another key', () => {
        // The phone set sexuel; the PC, open since yesterday, changes the font size only.
        let stored = clientConfig.applyChange({}, clientConfig.parseChange({
            set: [[['plugin-asl', 'safespace', 'sexuel'], 'toujours']],
        }));
        stored = clientConfig.applyChange(stored, clientConfig.parseChange({
            set: [[['scrollback_size'], 300]],
        }));

        expect(stored).toEqual({ 'plugin-asl': { safespace: { sexuel: 'toujours' } }, scrollback_size: 300 });
    });

    it('applies unsets before sets, so a leaf can become an object', () => {
        const merged = clientConfig.applyChange({ a: 1 }, clientConfig.parseChange({
            set: [[['a', 'b'], 2]],
            unset: [['a']],
        }));
        expect(merged).toEqual({ a: { b: 2 } });
    });

    it('takes arrays as leaves', () => {
        const merged = clientConfig.applyChange({ mots: ['x'] }, clientConfig.parseChange({
            set: [[['mots'], ['y', 'z']]],
        }));
        expect(merged).toEqual({ mots: ['y', 'z'] });
    });

    it('refuses malformed changes and prototype keys', () => {
        expect(clientConfig.parseChange(null)).toBe(null);
        expect(clientConfig.parseChange({ set: 'x' })).toBe(null);
        expect(clientConfig.parseChange({ set: [[[], 1]] })).toBe(null);
        expect(clientConfig.parseChange({ set: [[['a', ''], 1]] })).toBe(null);
        expect(clientConfig.parseChange({ set: [[['__proto__', 'x'], 1]] })).toBe(null);
        expect(clientConfig.parseChange({ unset: [['constructor']] })).toBe(null);
        expect(clientConfig.parseChange({ set: [[['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], 1]] })).toBe(null);
        expect(clientConfig.parseChange({})).toEqual({ set: [], unset: [] });
    });

    it('reads a corrupt or non-object stored value as empty', () => {
        expect(clientConfig.parseStored('')).toEqual({});
        expect(clientConfig.parseStored('{oops')).toEqual({});
        expect(clientConfig.parseStored('[1]')).toEqual({});
        expect(clientConfig.parseStored('{"a":1}')).toEqual({ a: 1 });
    });

    it('moves the revision forward at each write', () => {
        const first = clientConfig.bumpRevision(42);
        const second = clientConfig.bumpRevision(42);
        expect(second).toBeGreaterThan(first);
        expect(clientConfig.revisionOf(42)).toBe(second);
        expect(clientConfig.revisionOf(43)).toBe(0);
    });

    it('runs the writes of one account one at a time', async () => {
        const order = [];
        const slow = (name, ms) => () => new Promise((resolve) => setTimeout(() => {
            order.push(name);
            resolve(name);
        }, ms));
        await Promise.all([
            clientConfig.serialise(7, slow('a', 30)),
            clientConfig.serialise(7, slow('b', 1)),
        ]);
        expect(order).toEqual(['a', 'b']);
    });

    it('goes on after a failed write', async () => {
        await expect(clientConfig.serialise(8, () => Promise.reject(new Error('db')))).rejects.toThrow('db');
        await expect(clientConfig.serialise(8, () => Promise.resolve('ok'))).resolves.toBe('ok');
    });

    it('tells the Kiwi clients of the account only', () => {
        const sent = [];
        const client = (caps) => ({
            state: { caps: new Set(caps) },
            writeMsg: (...args) => sent.push([caps.join(','), ...args]),
        });
        const cons = { findAllUsersClients: (userId) => (userId === 5 ? [client(['bouncer']), client([])] : []) };

        clientConfig.notifyClients(cons, 5, 123);
        expect(sent).toEqual([['bouncer', 'BOUNCER', 'clientconfig', '123']]);
    });
});
