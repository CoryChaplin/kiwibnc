'use strict';

/**
 * A worker restart must not change the upstream nick of a connection whose socket survived.
 *
 * After a restart every outgoing row is loaded with connected=false and open() is called on it,
 * even when the sockets layer still holds the live IRC connection (it then answers
 * connection.existing and no new registration happens). loadConnectionInfo() used to replace the
 * current nick with the network's configured nick in that case, so the BNC believed a nick the
 * user no longer had: wrong nick in the 001 sent to clients, own messages doubled in Kiwi, PMs
 * filed under the user's own nick, later NICK changes ignored.
 */

function makeNetwork(overrides = {}) {
    return {
        host: 'irc.example.org',
        port: 6697,
        tls: true,
        tlsverify: false,
        bind_host: '127.0.0.1', // avoids the per-user bind_host lookup
        sasl_account: '',
        sasl_pass: '',
        name: 'Example',
        channels: '',
        nick: 'SoSo',
        username: 'soso',
        realname: 'SoSo',
        password: '',
        ...overrides,
    };
}

describe('loadConnectionInfo() and the current nick', () => {
    let ConnectionState;

    beforeEach(() => {
        global.l = { debug: jest.fn(), info: jest.fn(), trace: jest.fn() };
        delete require.cache[require.resolve('../../src/worker/connectionstate')];
        ConnectionState = require('../../src/worker/connectionstate').ConnectionState;
    });

    afterEach(() => {
        delete global.l;
    });

    function makeState(network) {
        const db = { users: { getNetwork: jest.fn().mockResolvedValue(network) } };
        const state = new ConnectionState('out-1', db);
        state.loaded = true;
        state.markDirty = jest.fn();
        return state;
    }

    it('keeps the current nick when reloaded with connected=false (worker restart)', async () => {
        const state = makeState(makeNetwork({ nick: 'SoSo' }));
        // As loaded from the connections row: the user had changed nick to "So", and
        // reconcileOutgoingConnections() reset connected to 0
        state.nick = 'So';
        state.connected = false;

        await state.loadConnectionInfo();

        expect(state.nick).toBe('So');
        expect(state.configuredNick).toBe('SoSo');
    });

    it('records an empty configured nick when the network is gone, without touching the nick', async () => {
        const state = makeState(null);
        state.nick = 'So';
        state.connected = false;

        await state.loadConnectionInfo();

        expect(state.nick).toBe('So');
        expect(state.configuredNick).toBe('');
    });
});

describe('onUpstreamConnected() applies the configured nick', () => {
    let ConnectionOutgoing;
    let upstream;

    beforeEach(() => {
        global.l = Object.assign(jest.fn(), { debug: jest.fn(), info: jest.fn(), error: jest.fn(), trace: jest.fn() });
        global.config = { get: jest.fn((key, def) => def) };

        delete require.cache[require.resolve('../../src/worker/connectionoutgoing')];
        jest.doMock('../../src/worker/hooks', () => ({
            emit: jest.fn().mockResolvedValue({ prevent: false, event: {} }),
        }));
        ConnectionOutgoing = require('../../src/worker/connectionoutgoing');

        upstream = new ConnectionOutgoing('out-1', {}, {}, { sendToSockets: jest.fn() }, new Map());
        upstream.state.markDirty = jest.fn();
        upstream.writeLine = jest.fn();
        upstream.state.username = 'soso';
        upstream.state.realname = 'SoSo';
    });

    afterEach(() => {
        jest.dontMock('../../src/worker/hooks');
        delete global.l;
        delete global.config;
    });

    function sentNick() {
        const call = upstream.writeLine.mock.calls.find((args) => String(args[0]).startsWith('NICK '));
        return call && call[0];
    }

    it('registers a new connection with the configured nick', async () => {
        upstream.state.nick = 'So';
        upstream.state.configuredNick = 'SoSo';

        await upstream.onUpstreamConnected();

        expect(upstream.state.nick).toBe('SoSo');
        expect(sentNick()).toBe('NICK SoSo');
    });

    it('keeps the current nick when the network has none configured', async () => {
        upstream.state.nick = 'So';
        upstream.state.configuredNick = '';

        await upstream.onUpstreamConnected();

        expect(upstream.state.nick).toBe('So');
        expect(sentNick()).toBe('NICK So');
    });
});
