'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const CONNECTOR_DIR = path.join(__dirname, '../..');

function findComponents(dir) {

    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'artifacts' || entry.name === 'node_modules') return [];
            return findComponents(full);
        }
        return entry.name === 'component.json' ? [full] : [];
    });
}

const components = findComponents(CONNECTOR_DIR).map(file => {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { name: json.name.split('.').pop(), json };
});
const withQuota = components.filter(c => c.json.quota);

describe('salesforce quota', () => {

    it('declares the quota in the components that call the API', () => {

        // Query and NewContact have no quota block (see the 1.9.2 PR).
        assert.strictEqual(withQuota.length, 31);
    });

    it('counts the quota per user, not for the whole tenant', () => {

        withQuota.forEach(({ name, json }) => {
            assert.strictEqual(json.quota.manager, 'appmixer:salesforce', name);
            assert.strictEqual(json.quota.resources, 'requests', name);
            assert.deepStrictEqual(json.quota.scope, { userId: '{{userId}}' }, name);
        });
    });

    it('lets polling triggers wait up to 30 s for the quota', () => {

        const ticks = withQuota.filter(c => c.json.tick);
        assert.deepStrictEqual(ticks.map(c => c.name).sort(), [
            'AccountStatusChange', 'ContactStatusChange', 'LeadStatusChange', 'NewEvent', 'NewLead',
            'NewOpportunity', 'RecordFieldChange', 'RecordUpdated', 'UpdatedOpportunity'
        ]);
        ticks.forEach(({ name, json }) => assert.strictEqual(json.quota.maxWait, 30000, name));
        withQuota.filter(c => !c.json.tick)
            .forEach(({ name, json }) => assert.strictEqual(json.quota.maxWait, undefined, name));
    });
});
