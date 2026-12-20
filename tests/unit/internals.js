'use strict';

const { redactSecrets } = require('../../src/extensions/internals');

describe('internals: redactSecrets', () => {
    function show(prop, value) {
        return JSON.parse(JSON.stringify(redactSecrets(prop, value), redactSecrets));
    }

    it('hides the server password', () => {
        expect(show('password', 'hunter2')).toBe('[redacted]');
    });

    it('hides the SASL password but keeps the account', () => {
        expect(show('sasl', { account: 'SoSo', password: 'hunter2' }))
            .toEqual({ account: 'SoSo', password: '[redacted]' });
    });

    it('hides the PASS kept in an incoming connection\'s reg.state', () => {
        expect(show('tempData', { 'reg.state': { nick: 'So', user: 'u', pass: 'soso/net:hunter2' } }))
            .toEqual({ 'reg.state': { nick: 'So', user: 'u', pass: '[redacted]' } });
    });

    it('leaves empty passwords and unrelated fields alone', () => {
        expect(show('password', '')).toBe('');
        expect(show('sasl', { account: '', password: '' })).toEqual({ account: '', password: '' });
        expect(show('nick', 'So')).toBe('So');
    });
});

describe('internals: HTML escaping', () => {
    const { buildTable, rawHtml, escapeHtml } = require('../../src/extensions/internals');

    it('escapes values coming from IRC, such as a channel topic', () => {
        const html = buildTable([{ topic: '"<img src=x onerror=alert(1)>"' }]);
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    it('escapes column names', () => {
        expect(buildTable([{ '<b>': 1 }])).toContain('<th>&lt;b&gt;</th>');
    });

    it('keeps HTML we built ourselves, such as the connection link', () => {
        const html = buildTable([{ id: rawHtml('<a href="?conid=abc">abc</a>') }]);
        expect(html).toContain('<td><a href="?conid=abc">abc</a></td>');
    });

    it('escapes quotes and ampersands', () => {
        expect(escapeHtml(`a&b"c'd`)).toBe('a&amp;b&quot;c&#39;d');
    });
});
