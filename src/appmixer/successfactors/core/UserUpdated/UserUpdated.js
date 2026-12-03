'use strict';

const lib = require('../../lib');

// Polls GET /odata/v2/User?$filter=lastModifiedDateTime ge <cursor>, oldest change first.
// Deduplicated on user ID + lastModifiedDateTime (lib.pollByTimestamp), so a user changed twice
// fires twice and an unchanged user returned again does not fire.
const FIELD = 'lastModifiedDateTime';

const spec = (context) => {

    const { includeInactive, filter } = context.properties;
    return {
        entity: 'User',
        field: FIELD,
        filter: lib.andFilters(includeInactive ? lib.ALL_USER_STATUSES_FILTER : null, filter),
        query: lib.userQuery(context),
        keyOf: record => record.userId,
        map: lib.mapUser
    };
};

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
            throw new context.CancelError('No user matches the trigger settings. Change a user in SuccessFactors to get test data.');
        }
        return context.sendJson(map(record), 'out');
    }
};
