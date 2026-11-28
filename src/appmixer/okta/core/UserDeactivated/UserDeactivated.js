'use strict';

const lib = require('../../lib');

// Polling trigger on the System Log (GET /api/v1/logs), event user.lifecycle.deactivate.
// https://developer.okta.com/docs/reference/system-log-query/ - see lib.pollEvents().
const EVENT_TYPE = 'user.lifecycle.deactivate';

const filterOf = () => lib.eventFilter(EVENT_TYPE);

const map = event => lib.mapEvent(event);

module.exports = {

    async start(context) {

        return lib.startPolling(context, filterOf(context));
    },

    async tick(context) {

        return lib.pollEvents(context, { filter: filterOf(context), map });
    },

    // Flow Test Mode: the newest matching event of the last 7 days, same request and mapping.
    async test(context) {

        const event = await lib.latestEvent(context, filterOf(context));
        if (!event) {
            throw new context.CancelError(
                'There was no user deactivated event in the System Log of this Okta org in the last 7 days. ' +
                'Cause one in Okta and test again.'
            );
        }
        return context.sendJson(map(event), 'out');
    }
};
