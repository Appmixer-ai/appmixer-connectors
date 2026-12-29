'use strict';

const assert = require('assert');
const path = require('path');

// The engine installs this module with `npm ci`, so the lockfile is what ships.
const pkg = require('../../package.json');
const lock = require('../../package-lock.json');

const atLeast = (version, min) => {
    const a = version.split('.').map(Number);
    const b = min.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
};

describe('utils.chat dependencies', function() {

    it('package-lock.json is in sync with package.json (npm ci would fail otherwise)', function() {
        assert.deepStrictEqual(lock.packages[''].dependencies, pkg.dependencies);
        for (const [name, version] of Object.entries(pkg.dependencies)) {
            assert.strictEqual(lock.packages[path.posix.join('node_modules', name)].version, version, name);
        }
    });

    it('semver is not vulnerable to GHSA-rfgr-cjwv-66j6 (fixed in 7.8.6)', function() {
        const semvers = Object.entries(lock.packages).filter(([key]) => /(^|\/)node_modules\/semver$/.test(key));
        assert.ok(semvers.length > 0, 'semver is in the lockfile');
        for (const [key, entry] of semvers) {
            assert.ok(atLeast(entry.version, '7.8.6'), `${key} is ${entry.version}`);
        }
    });
});
