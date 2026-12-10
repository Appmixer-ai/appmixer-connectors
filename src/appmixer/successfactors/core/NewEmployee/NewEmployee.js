'use strict';

const lib = require('../../lib');

// Polls GET /odata/v2/EmpEmployment?$filter=createdDateTime ge <cursor>&$expand=userNav.
// Needs Employee Central. Every new employment (hire, rehire, global assignment) fires once.
const FIELD = 'createdDateTime';

const spec = (context) => ({
    entity: 'EmpEmployment',
    field: FIELD,
    filter: lib.andFilters(context.properties.filter),
    query: { expand: lib.EMPLOYMENT_EXPAND },
    map: lib.mapEmployment
});

module.exports = {

    async tick(context) {

        if (!lib.isPollDue(context.state, context.properties.pollingInterval)) {
            return;
        }
        return lib.withTickLock(context, () => lib.pollByTimestamp(context, spec(context)));
    },

    async test(context) {

        const { entity, field, filter, query, map } = spec(context);
        const record = await lib.fetchNewest(context, entity, field, filter, query);
        if (!record) {
            throw new context.CancelError('No employment matches the trigger settings. Hire an employee in SuccessFactors to get test data.');
        }
        return context.sendJson(map(record), 'out');
    }
};
