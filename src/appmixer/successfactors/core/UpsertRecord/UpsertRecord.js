'use strict';

const lib = require('../../lib');

// POST /odata/v2/upsert - insert or update, the record says which entity through __metadata.uri.
// https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/c1330c5b2034472b909509fafcfe1471.html
// The call answers HTTP 200 even when the record was rejected; lib.checkUpsertResults() reads the
// per-record status and fails the component on ERROR.
module.exports = {

    async receive(context) {

        const { entity, key, record, purgeType } = context.messages.in.content;

        const entitySet = lib.entitySetName(context, entity);
        if (record === undefined || record === null || record === '') {
            throw new context.CancelError('Record is required!');
        }
        const fields = lib.parseJsonInput(context, record, 'Record');
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
            throw new context.CancelError('Record must be a JSON object of the entity\'s properties.');
        }

        const hasKey = key !== undefined && key !== null && String(key).trim() !== '';
        const uri = hasKey
            ? `${entitySet}(${decodeURIComponent(lib.keyPredicate(context, key))})`
            : entitySet;
        const properties = { ...fields };
        delete properties[lib.METADATA_KEY];
        const body = {
            [lib.METADATA_KEY]: hasKey ? { uri } : { uri, type: `SFOData.${entitySet}` },
            ...properties
        };

        const params = purgeType === 'full' ? { purgeType: 'full' } : {};
        const { data } = await lib.request(context, {
            method: 'POST',
            path: lib.odataPath('upsert', params),
            data: body
        });

        const result = lib.checkUpsertResults(context, data);
        return context.sendJson({
            key: result.key === undefined ? null : result.key,
            status: result.status,
            editStatus: result.editStatus,
            httpCode: result.httpCode,
            message: result.message || '',
            index: result.index
        }, 'out');
    }
};
