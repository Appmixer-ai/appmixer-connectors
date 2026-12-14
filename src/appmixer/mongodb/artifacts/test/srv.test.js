'use strict';

const assert = require('assert');
const dns = require('dns');
const { resolveSrvUri, isAllowedTarget } = require('../../srv');

describe('mongodb srv.js (GHSA-qmhq-mh7j-xr7c)', function() {

    const original = {
        resolveSrv: dns.promises.resolveSrv,
        resolveTxt: dns.promises.resolveTxt
    };
    let lookups;

    function stubDns({ srv = [], txt = null, txtError = null }) {

        lookups = [];
        dns.promises.resolveSrv = async name => {
            lookups.push(`SRV ${name}`);
            return srv;
        };
        dns.promises.resolveTxt = async name => {
            lookups.push(`TXT ${name}`);
            if (txtError) {
                const err = new Error(txtError);
                err.code = txtError;
                throw err;
            }
            return txt || [];
        };
    }

    const atlas = [
        { name: 'cluster0-shard-00-00.abcde.mongodb.net', port: 27017, priority: 0, weight: 0 },
        { name: 'cluster0-shard-00-01.abcde.mongodb.net', port: 27017, priority: 0, weight: 0 },
        { name: 'cluster0-shard-00-02.abcde.mongodb.net.', port: 27018, priority: 0, weight: 0 }
    ];
    const hosts = 'cluster0-shard-00-00.abcde.mongodb.net:27017,cluster0-shard-00-01.abcde.mongodb.net:27017,' +
        'cluster0-shard-00-02.abcde.mongodb.net:27018';

    afterEach(function() {
        dns.promises.resolveSrv = original.resolveSrv;
        dns.promises.resolveTxt = original.resolveTxt;
    });

    describe('connection strings that are not mongodb+srv://', function() {

        it('returns a mongodb:// connection string unchanged, without DNS lookups', async function() {
            stubDns({ srv: atlas });
            const uri = 'mongodb://user:p%40ss@db1.example.com:27017,db2.example.com/app?replicaSet=rs0';
            assert.strictEqual(await resolveSrvUri(uri), uri);
            assert.deepStrictEqual(lookups, []);
        });

        it('returns non-string values unchanged', async function() {
            assert.strictEqual(await resolveSrvUri(undefined), undefined);
        });
    });

    describe('the advisory proof of concept', function() {

        it('refuses a target that only ends with the parent domain after a slash', async function() {
            stubDns({ srv: [{ name: 'attacker.exampl/.example.com', port: 27017 }] });
            await assert.rejects(
                resolveSrvUri('mongodb+srv://user:pass@cluster.example.com/db'),
                /Refusing SRV record target "attacker.exampl\/.example.com"/
            );
        });

        it('refuses the whole record set when one target is rogue', async function() {
            stubDns({ srv: [atlas[0], { name: '127.0.0.1/.abcde.mongodb.net', port: 27017 }] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /Refusing SRV record target/);
        });

        it('does not read the TXT record after refusing a target', async function() {
            stubDns({ srv: [{ name: 'evil.com/.example.com', port: 27017 }], txt: [['authSource=admin']] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster.example.com'));
            assert.deepStrictEqual(lookups, ['SRV _mongodb._tcp.cluster.example.com']);
        });
    });

    describe('isAllowedTarget()', function() {

        const srvHost = 'cluster0.abcde.mongodb.net';
        [
            'attacker.exampl/.abcde.mongodb.net',
            'attacker.example:1/.abcde.mongodb.net',
            'attacker.example@x.abcde.mongodb.net',
            'attacker.example?.abcde.mongodb.net',
            'host .abcde.mongodb.net',
            'xabcde.mongodb.net',
            'abcde.mongodb.net',
            'evil.mongodb.net',
            'a.fake-abcde.mongodb.net',
            '-bad.abcde.mongodb.net',
            'a..abcde.mongodb.net',
            ''
        ].forEach(target => {
            it(`refuses "${target}"`, function() {
                assert.strictEqual(isAllowedTarget(target, srvHost), false);
            });
        });

        [
            'cluster0-shard-00-00.abcde.mongodb.net',
            'CLUSTER0-SHARD-00-00.ABCDE.MONGODB.NET',
            'cluster0-shard-00-00.abcde.mongodb.net.',
            'a.b.abcde.mongodb.net'
        ].forEach(target => {
            it(`accepts "${target}"`, function() {
                assert.strictEqual(isAllowedTarget(target, srvHost), true);
            });
        });

        it('accepts a target when the SRV host has a trailing dot', function() {
            assert.strictEqual(isAllowedTarget('a.example.com', 'cluster.example.com.'), true);
        });
    });

    describe('resolving to a seed list', function() {

        it('builds a mongodb:// seed list with TLS and the TXT options (Atlas)', async function() {
            stubDns({ srv: atlas, txt: [['authSource=admin&replicaSet=atlas-xyz-shard-0']] });
            const uri = await resolveSrvUri('mongodb+srv://user:p%40ss@cluster0.abcde.mongodb.net/mydb?retryWrites=true&w=majority');
            assert.strictEqual(uri, `mongodb://user:p%40ss@${hosts}/mydb` +
                '?retryWrites=true&w=majority&authSource=admin&replicaSet=atlas-xyz-shard-0&tls=true');
            assert.deepStrictEqual(lookups, [
                'SRV _mongodb._tcp.cluster0.abcde.mongodb.net',
                'TXT cluster0.abcde.mongodb.net'
            ]);
        });

        it('works without credentials, path or query, and without a TXT record', async function() {
            stubDns({ srv: atlas, txtError: 'ENODATA' });
            assert.strictEqual(await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), `mongodb://${hosts}/?tls=true`);
        });

        it('treats ENOTFOUND on the TXT record as no TXT record', async function() {
            stubDns({ srv: atlas, txtError: 'ENOTFOUND' });
            assert.strictEqual(await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/'), `mongodb://${hosts}/?tls=true`);
        });

        it('fails on other TXT lookup errors', async function() {
            stubDns({ srv: atlas, txtError: 'ESERVFAIL' });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /ESERVFAIL/);
        });

        it('lets the connection string win over the TXT record, case-insensitively', async function() {
            stubDns({ srv: atlas, txt: [['authSource=admin&replicaSet=rs-from-dns']] });
            const uri = await resolveSrvUri('mongodb+srv://u:p@cluster0.abcde.mongodb.net/db?authsource=other&REPLICASET=mine');
            assert.strictEqual(uri, `mongodb://u:p@${hosts}/db?authsource=other&REPLICASET=mine&tls=true`);
        });

        it('keeps the user\'s tls/ssl choice', async function() {
            stubDns({ srv: atlas });
            assert.strictEqual(await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/?tls=false'), `mongodb://${hosts}/?tls=false`);
            assert.strictEqual(await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/?ssl=true'), `mongodb://${hosts}/?ssl=true`);
        });

        it('skips a TXT authSource without credentials or with an external mechanism', async function() {
            stubDns({ srv: atlas, txt: [['authSource=admin']] });
            assert.strictEqual(await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), `mongodb://${hosts}/?tls=true`);
            assert.strictEqual(
                await resolveSrvUri('mongodb+srv://AKIA:secret@cluster0.abcde.mongodb.net/?authMechanism=MONGODB-AWS'),
                `mongodb://AKIA:secret@${hosts}/?authMechanism=MONGODB-AWS&tls=true`
            );
        });

        it('adds loadBalanced only when the TXT record says true', async function() {
            stubDns({ srv: [atlas[0]], txt: [['loadBalanced=true']] });
            assert.strictEqual(
                await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'),
                'mongodb://cluster0-shard-00-00.abcde.mongodb.net:27017/?loadBalanced=true&tls=true'
            );
            stubDns({ srv: [atlas[0]], txt: [['loadBalanced=false']] });
            assert.strictEqual(
                await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'),
                'mongodb://cluster0-shard-00-00.abcde.mongodb.net:27017/?tls=true'
            );
        });

        it('keeps option values exactly as written', async function() {
            stubDns({ srv: [atlas[0]] });
            const uri = await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/?appName=a+b&readPreferenceTags=dc:ny,rack:1');
            assert.strictEqual(uri, 'mongodb://cluster0-shard-00-00.abcde.mongodb.net:27017/?appName=a+b&readPreferenceTags=dc:ny,rack:1&tls=true');
        });

        it('uses srvServiceName and removes the SRV-only options', async function() {
            stubDns({ srv: atlas });
            const uri = await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/?srvServiceName=customname&w=1');
            assert.strictEqual(uri, `mongodb://${hosts}/?w=1&tls=true`);
            assert.strictEqual(lookups[0], 'SRV _customname._tcp.cluster0.abcde.mongodb.net');
        });

        it('limits the seed list to srvMaxHosts', async function() {
            stubDns({ srv: atlas });
            const uri = await resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net/?srvMaxHosts=2');
            const seed = uri.replace('mongodb://', '').split('/')[0].split(',');
            assert.strictEqual(seed.length, 2);
            seed.forEach(host => assert.ok(hosts.split(',').includes(host), host));
            assert.ok(uri.endsWith('/?tls=true'), uri);
        });
    });

    describe('invalid connection strings and DNS answers', function() {

        [
            ['mongodb+srv://a.example.com:27017', /without a port/],
            ['mongodb+srv://a.example.com,b.example.com', /exactly one host name/],
            ['mongodb+srv://example.com', /host name, a domain name and a TLD/],
            ['mongodb+srv://bad_host.example.com', /host name, a domain name and a TLD/],
            ['mongodb+srv://cluster0.abcde.mongodb.net/?directConnection=true', /directConnection/],
            ['mongodb+srv://cluster0.abcde.mongodb.net/?srvMaxHosts=-1', /srvMaxHosts/],
            ['mongodb+srv://cluster0.abcde.mongodb.net/?srvMaxHosts=1&replicaSet=rs0', /replicaSet option with srvMaxHosts/]
        ].forEach(([uri, error]) => {
            it(`rejects ${uri}`, async function() {
                stubDns({ srv: atlas });
                await assert.rejects(resolveSrvUri(uri), error);
            });
        });

        it('rejects an empty SRV answer', async function() {
            stubDns({ srv: [] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /No SRV records/);
        });

        it('rejects an invalid port', async function() {
            stubDns({ srv: [{ name: 'a.abcde.mongodb.net', port: 0 }] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /port/);
        });

        it('rejects multiple TXT records, unknown TXT options and empty TXT values', async function() {
            stubDns({ srv: atlas, txt: [['authSource=admin'], ['replicaSet=rs0']] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /Multiple TXT records/);
            stubDns({ srv: atlas, txt: [['tlsInsecure=true']] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /may only set/);
            stubDns({ srv: atlas, txt: [['authSource=']] });
            await assert.rejects(resolveSrvUri('mongodb+srv://cluster0.abcde.mongodb.net'), /empty "authSource"/);
        });

        it('joins a TXT record split into several strings', async function() {
            stubDns({ srv: [atlas[0]], txt: [['authSource=ad', 'min']] });
            assert.strictEqual(
                await resolveSrvUri('mongodb+srv://u:p@cluster0.abcde.mongodb.net'),
                'mongodb://u:p@cluster0-shard-00-00.abcde.mongodb.net:27017/?authSource=admin&tls=true'
            );
        });
    });
});
