'use strict';

const lib = require('../../lib');

function events(properties) {

    const list = ['sync_error'];
    if (properties.includeRateErrors) {
        list.push('rate_error');
    }
    if (properties.includeSyncWarnings) {
        list.push('sync_warning');
    }
    return list;
}

module.exports = {

    ...lib.simpleWebhookTrigger(events),

    async test(context) {

        throw new context.CancelError('Channex has no API to read past sync errors as webhook events. Start the flow; it triggers when a connected channel reports an error.');
    }
};
