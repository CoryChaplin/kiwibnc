/**
 * Internals extension
 * 
 * Browse the internal state of the BNC at runtime. List all connections and their properties, then
 * dig into an individual connection to see its IRC or client connection state.
 * While great for debugging and developing on kiwibnc, it reveals nearly everything about a
 * connection (channels, keys, nicks, hosts...). Passwords are redacted and every value is
 * HTML-escaped, but this may still not be great in production!
 *
 * Access needs HTTP Basic auth with the username and password of a kiwibnc admin account; serve it
 * over HTTPS only. Optionally restrict it to some client addresses as well, in config.ini:
 *   [webserver]
 *   internals_allowed_hosts = ["203.0.113.0/24"]
 */

const IpCidr = require('ip-cidr');

module.exports.init = async function init(hooks, app) {
    hooks.on('available_isupports', async event => {
        event.tokens.push('kiwibnc/httpapi');
    });

    app.webserver.router.get('/internals/', makeInternalsAuth(app), async ctx => {
        ctx.set('Cache-Control', 'no-store');
        let query = ctx.request.query;
        
        let out = '<h2>KiwiBNC internals</h2>\n';

        if (query.conid) {
            let con = app.cons.get(query.conid);
            if (!con) {
                ctx.type = 'text/plain';
                ctx.body = `Connection ${query.conid} not found`;
                return;
            }

            // Connection info table
            let ignoreProps = 'db buffers'.split(' ');
            let rows = [];
            for (let prop in con.state) {
                if (ignoreProps.includes(prop)) {
                    continue;
                }

                let val = '';
                try {
                    if (con.state[prop] instanceof Set) {
                        val = JSON.stringify([...con.state[prop].values()], redactSecrets);
                    } else {
                        val = JSON.stringify(redactSecrets(prop, con.state[prop]), redactSecrets);
                    }
                } catch (err) {
                    val = '';
                }
                rows.push({
                    Property: prop,
                    Value: val,
                });
            }

            out += '<a href="/internals/">Back to connection list</a>';
            out += `<h3>Connection state for ${conTypeToStr(con.state.type)} ${escapeHtml(query.conid)}</h3>`;
            out += buildTable(rows);


            // Buffers table
            rows = [];
            let bufferUsersRows = [];
            for (let bufferId of Object.keys(con.state.buffers)) {
                let buffer = con.state.buffers[bufferId];
                rows.push({
                    id: JSON.stringify(bufferId),
                    name: JSON.stringify(buffer.name),
                    key: JSON.stringify(buffer.key),
                    joined: JSON.stringify(buffer.joined),
                    shouldBeJoined: JSON.stringify(buffer.shouldBeJoined),
                    partReceived: JSON.stringify(buffer.partReceived),
                    topic: JSON.stringify(buffer.topic),
                    modes: JSON.stringify(buffer.modes),
                    status: JSON.stringify(buffer.status),
                    isChannel: JSON.stringify(buffer.isChannel),
                    lastSeen: JSON.stringify(buffer.lastSeen),
                    notifyLevel: JSON.stringify(buffer.notifyLevel),
                });

                for (let userId of Object.keys(buffer.users)) {
                    let user = buffer.users[userId];
                    bufferUsersRows.push({
                        Buffer: buffer.name,
                        User: JSON.stringify(userId),
                        '': JSON.stringify(user),
                    });
                }
            }

            out += `<h3>Buffers</h3>`;
            out += buildTable(rows);

            out += `<h3>User Lists</h3>`;
            out += buildTable(bufferUsersRows);

        } else {
            let rows = [];
            app.cons.map.forEach(con => {
                let row = {};
                rows.push(row);

                let state = con.state;

                let conId = escapeHtml(state.conId);
                row.id = rawHtml(`<a href="?conid=${encodeURIComponent(state.conId)}">${conId}</a>`);
                row.type = conTypeToStr(state.type),
                row.connected = state.connected;
                row.nick = state.nick;
                row.account = state.account;
                row.clientid = state.clientid;
                row.username = state.username;
                row.host = state.host;
                row.port = state.port;
                row.tls = state.tls;
                row.netRegistered = state.netRegistered;
                row.receivedMotd = state.receivedMotd;
                row.authUserId = state.authUserId;
                row.authNetworkId = state.authNetworkId;
                row.authNetworkName = state.authNetworkName;
                row.authAdmin = state.authAdmin;
            });

            out += '<h3>Connections</h3>';
            out += buildTable(rows);
        }

        ctx.body = out;
    });
};

// Koa middleware: only kiwibnc admins, authenticated with HTTP Basic auth, and only from
// webserver.internals_allowed_hosts when that is set
function makeInternalsAuth(app) {
    return async function internalsAuth(ctx, next) {
        if (!hostAllowed(app.conf.get('webserver.internals_allowed_hosts', []), ctx.ip)) {
            ctx.response.status = 403;
            return;
        }

        let creds = parseBasicAuth(ctx.headers['authorization']);
        let user = creds && await app.userDb.authUser(creds.username, creds.password, ctx.ip);
        if (!user || !user.admin) {
            if (creds) {
                l.info(`[internals] refused access to ${JSON.stringify(creds.username)} from ${ctx.ip}`);
            }
            ctx.set('WWW-Authenticate', 'Basic realm="kiwibnc internals", charset="UTF-8"');
            ctx.response.status = 401;
            return;
        }

        await next();
    };
}
module.exports.makeInternalsAuth = makeInternalsAuth;

function parseBasicAuth(header) {
    let m = /^Basic\s+(\S+)$/i.exec(header || '');
    if (!m) {
        return null;
    }

    let decoded = Buffer.from(m[1], 'base64').toString('utf8');
    let idx = decoded.indexOf(':');
    if (idx === -1) {
        return null;
    }

    return { username: decoded.substr(0, idx), password: decoded.substr(idx + 1) };
}
module.exports.parseBasicAuth = parseBasicAuth;

// An empty or missing list means no address restriction
function hostAllowed(allowed, ip) {
    if (!Array.isArray(allowed) || allowed.length === 0) {
        return true;
    }

    return allowed.some((range) => {
        if (!IpCidr.isValidAddress(range)) {
            l.error('[internals] invalid CIDR in webserver.internals_allowed_hosts:', range);
            return false;
        }
        return new IpCidr(range).contains(ip);
    });
}
module.exports.hostAllowed = hostAllowed;

// JSON.stringify replacer that hides credentials: the server password, sasl.password, the
// PASS kept in an incoming connection's reg.state, and anything else whose key mentions "pass".
const REDACTED = '[redacted]';
function redactSecrets(key, value) {
    if (/pass/i.test(key) && value) {
        return REDACTED;
    }
    return value;
}
module.exports.redactSecrets = redactSecrets;

function conTypeToStr(type) {
    let types = ['Outgoing', 'Incoming', 'Server'];
    return types[type] || `Unknown-${type}`;
}
// Everything shown here comes from IRC (topics, nicks, realnames, modes...), so anyone on the
// network could otherwise inject HTML and script into the page of the admin reading it.
function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
module.exports.escapeHtml = escapeHtml;

// Marks a cell value as HTML we built ourselves, so buildTable() doesn't escape it
function rawHtml(html) {
    return { rawHtml: html };
}

function cellHtml(value) {
    if (value && typeof value === 'object' && typeof value.rawHtml === 'string') {
        return value.rawHtml;
    }
    return escapeHtml(value);
}

function buildTable(rows) {
    let out = '<table border=1>';
    out += '<tr>';
    for(let colName in rows[0]) {
        out += `<th>${escapeHtml(colName)}</th>`;
    }
    out += '</tr>';

    rows.forEach(row => {
        out += '<tr>';
        for(let colName in row) {
            out += `<td>${cellHtml(row[colName])}</td>`;
        }
        out += '</tr>';
    });
    out += '</table>';

    return out;
}
module.exports.buildTable = buildTable;
module.exports.rawHtml = rawHtml;
