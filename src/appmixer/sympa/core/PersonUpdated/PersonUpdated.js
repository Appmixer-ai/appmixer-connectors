'use strict';

const lib = require('../../lib');

// Sympa has no webhooks. Each poll (at the Polling Interval, default 15 minutes, because the API
// allows 100 requests per hour per interface) reads the people modified in a window reaching back
// at least an hour (reads lag behind writes by up to 30 minutes):
//   GET /api/{Person interface}?$filter=modified gt <t>&$orderby=modified desc&$top=500
// A change fires once, identified by Employee_number + modified, and only when it happened after
// the flow start.
module.exports = {

    async start(context) {

        return context.saveState({ since: new Date().toISOString(), lastPollAt: null, known: {} });
    },

    async tick(context) {

        const people = await lib.pollUpdatedPeople(context);
        for (const person of people) {
            await context.sendJson(person, 'out');
        }
    },

    // Flow Test Mode: the most recently modified person, through the same request as tick().
    async test(context) {

        const person = await lib.fetchNewestPerson(context, 'modified');
        if (!person) {
            throw new context.CancelError('The Person interface returned no person to use as test data.');
        }
        return context.sendJson(person, 'out');
    }
};
