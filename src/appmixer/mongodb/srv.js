'use strict';
const dns = require('dns');

// GHSA-qmhq-mh7j-xr7c (CVE-2026-126837): mongodb drivers before 7.8.0 accept an SRV target such as
// `attacker.example/.cluster.example.com`, which passes their parent-domain check but is parsed as
// host `attacker.example`. 7.8.0+ needs Node 20.19, the engine runs Node 18, so the connector resolves
// `mongodb+srv://` itself, validates every target strictly and hands the driver a `mongodb://` seed
// list. The driver then never resolves SRV (and never polls it), which is the advisory's workaround.

// Options a TXT record may set, as in the driver and the SRV spec.
const TXT_OPTIONS = ['authSource', 'replicaSet', 'loadBalanced'];
// Mechanisms whose credentials always use $external: a TXT authSource does not apply to them.
const EXTERNAL_AUTH_MECHANISMS = ['GSSAPI', 'MONGODB-AWS', 'MONGODB-X509', 'MONGODB-OIDC', 'PLAIN'];
// Options that only exist for mongodb+srv:// and are rejected in a mongodb:// URI.
const SRV_ONLY_OPTIONS = ['srvServiceName', 'srvMaxHosts'];

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

function normalizeHost(name) {

    return String(name).toLowerCase().replace(/\.$/, '');
}

function isValidHostname(host) {

    if (!host || host.length > 253) return false;
    return host.split('.').every(label => LABEL.test(label));
}

// The target must be a valid DNS name in the SRV host's parent domain, on a label boundary.
function isAllowedTarget(target, srvHost) {

    const host = normalizeHost(target);
    const parent = normalizeHost(srvHost).split('.').slice(1).join('.');
    return isValidHostname(host) && host.endsWith(`.${parent}`);
}

function findOption(params, name) {

    for (const key of params.keys()) {
        if (key.toLowerCase() === name.toLowerCase()) return key;
    }
}

function shuffle(items) {

    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

async function resolveTxtOptions(srvHost) {

    let records;
    try {
        records = await dns.promises.resolveTxt(srvHost);
    } catch (err) {
        if (err.code === 'ENODATA' || err.code === 'ENOTFOUND') return new URLSearchParams();
        throw err;
    }
    if (records.length === 0) return new URLSearchParams();
    if (records.length > 1) {
        throw new Error(`Multiple TXT records found for ${srvHost}.`);
    }

    const options = new URLSearchParams(records[0].join(''));
    for (const [key, value] of options) {
        if (!TXT_OPTIONS.includes(key)) {
            throw new Error(`The TXT record of ${srvHost} may only set ${TXT_OPTIONS.join(', ')}, found "${key}".`);
        }
        if (value === '') {
            throw new Error(`The TXT record of ${srvHost} sets an empty "${key}".`);
        }
    }
    return options;
}

/**
 * Turn a `mongodb+srv://` connection string into an equivalent `mongodb://` seed list.
 * Any other connection string is returned unchanged.
 * @param {string} connectionUri
 * @return {Promise<string>}
 */
async function resolveSrvUri(connectionUri) {

    if (typeof connectionUri !== 'string' || !/^mongodb\+srv:\/\//i.test(connectionUri.trim())) {
        return connectionUri;
    }

    const match = connectionUri.trim().match(/^mongodb\+srv:\/\/(?:([^/?]*)@)?([^/?@]*)(\/[^?]*)?(?:\?(.*))?$/i);
    if (!match) {
        throw new Error('Invalid mongodb+srv:// connection string.');
    }
    const [, userInfo, srvHost, path, query] = match;

    if (srvHost.includes(',') || srvHost.includes(':')) {
        throw new Error('A mongodb+srv:// connection string must contain exactly one host name, without a port.');
    }
    if (!isValidHostname(normalizeHost(srvHost)) || normalizeHost(srvHost).split('.').length < 3) {
        throw new Error('A mongodb+srv:// host must include a host name, a domain name and a TLD.');
    }

    // Read the options with URLSearchParams (as the driver does), but keep the user's own text as is.
    const params = new URLSearchParams(query || '');
    const queryParts = (query || '').split('&').filter(Boolean);
    const added = [];

    const serviceNameKey = findOption(params, 'srvServiceName');
    const serviceName = serviceNameKey ? params.get(serviceNameKey) : 'mongodb';
    const maxHostsKey = findOption(params, 'srvMaxHosts');
    const maxHosts = maxHostsKey ? parseInt(params.get(maxHostsKey), 10) : 0;
    if (Number.isNaN(maxHosts) || maxHosts < 0) {
        throw new Error('srvMaxHosts must be a non-negative integer.');
    }

    const directConnectionKey = findOption(params, 'directConnection');
    if (directConnectionKey && params.get(directConnectionKey) === 'true') {
        throw new Error('A mongodb+srv:// connection string does not support directConnection=true.');
    }

    const records = await dns.promises.resolveSrv(`_${serviceName}._tcp.${srvHost}`);
    if (!records.length) {
        throw new Error(`No SRV records found for ${srvHost}.`);
    }
    for (const record of records) {
        if (!isAllowedTarget(record.name, srvHost)) {
            // Refuse the whole record set: one rogue target means the DNS answer is not trustworthy.
            throw new Error(`Refusing SRV record target "${record.name}" for ${srvHost}: ` +
                'it is not a host name in the same domain.');
        }
        if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) {
            throw new Error(`Refusing SRV record port "${record.port}" for ${srvHost}.`);
        }
    }

    let hosts = records.map(record => `${normalizeHost(record.name)}:${record.port}`);
    if (maxHosts > 0 && hosts.length > maxHosts) {
        hosts = shuffle(hosts).slice(0, maxHosts);
    }

    const txtOptions = await resolveTxtOptions(srvHost);
    const mechanismKey = findOption(params, 'authMechanism');
    const mechanism = mechanismKey ? params.get(mechanismKey).toUpperCase() : null;
    for (const [key, value] of txtOptions) {
        if (findOption(params, key)) continue; // The connection string wins over the TXT record.
        if (key === 'authSource' && (!userInfo || EXTERNAL_AUTH_MECHANISMS.includes(mechanism))) continue;
        if (key === 'loadBalanced' && value !== 'true') continue;
        params.set(key, value);
        added.push(`${key}=${encodeURIComponent(value)}`);
    }

    if (findOption(params, 'replicaSet') && maxHosts > 0) {
        throw new Error('Cannot combine replicaSet option with srvMaxHosts.');
    }

    // mongodb+srv:// implies TLS unless the connection string says otherwise.
    if (!findOption(params, 'tls') && !findOption(params, 'ssl')) {
        added.push('tls=true');
    }

    const srvOnly = SRV_ONLY_OPTIONS.map(name => name.toLowerCase());
    const kept = queryParts.filter(part => {
        let key = part.split('=')[0];
        try {
            key = decodeURIComponent(key.replace(/\+/g, ' '));
        } catch (err) {
            return true; // Left for the driver to reject.
        }
        return !srvOnly.includes(key.toLowerCase());
    });
    const search = kept.concat(added).join('&');
    return `mongodb://${userInfo !== undefined ? `${userInfo}@` : ''}${hosts.join(',')}${path || '/'}` +
        (search ? `?${search}` : '');
}

module.exports = { resolveSrvUri, isAllowedTarget };
