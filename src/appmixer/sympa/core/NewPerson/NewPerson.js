'use strict';

const lib = require('../../lib');

// Sympa has no webhooks. Each poll (at the Polling Interval, default 15 minutes, because the API
// allows 100 requests per hour per interface) reads the people created or modified in a window
// reaching back at least an hour (reads lag behind writes by up to 30 minutes):
//   GET /api/{Person interface}?$filter=(created gt <t>) or (modified gt <t>)&$orderby=created desc&$top=500
// A person fires once, by Employee_number: when "created" is set, if it is after the flow start;
// when Sympa returns the 0001-01-01T00:00:00 placeholder for an empty "created", if the employee
// number was not in the baseline taken at the flow start (all employee numbers, one request).
module.exports = {

    async start(context) {

        return lib.startNewPerson(context);
    },

    async tick(context) {

        const people = await lib.pollNewPeople(context);
        for (const person of people) {
            await context.sendJson(person, 'out');
        }
    },

    // Flow Test Mode: the most recently created person, through the same request as tick().
    async test(context) {

        const person = await lib.fetchNewestPerson(context, 'created');
        if (!person) {
            throw new context.CancelError('The Person interface returned no person to use as test data.');
        }
        return context.sendJson(person, 'out');
    }
};
