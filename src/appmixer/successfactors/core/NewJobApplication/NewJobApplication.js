'use strict';

const lib = require('../../lib');

// Polls GET /odata/v2/JobApplication?$filter=applicationId gt <highest seen>, lowest ID first.
// applicationId is assigned in ascending order, so an ID above the highest one seen is a new
// application; an older application that is merely edited does not fire.
const FIELD = 'applicationId';

const spec = (context) => {

    const { jobReqId } = context.properties;
    return {
        entity: 'JobApplication',
        field: FIELD,
        filter: jobReqId ? `jobReqId eq ${lib.numericOrQuoted(jobReqId)}` : undefined,
        map: lib.cleanRecord
    };
};

module.exports = {

    async tick(context) {

        if (!lib.isPollDue(context.state, context.properties.pollingInterval)) {
            return;
        }
        return lib.withTickLock(context, () => lib.pollByNumericId(context, spec(context)));
    },

    async test(context) {

        const { entity, field, filter, map } = spec(context);
        const record = await lib.fetchNewest(context, entity, field, filter);
        if (!record) {
            throw new context.CancelError('No job application matches the trigger settings. Apply to a job requisition to get test data.');
        }
        return context.sendJson(map(record), 'out');
    }
};
