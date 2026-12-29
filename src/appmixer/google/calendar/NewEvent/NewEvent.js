'use strict';
const { calendar: googleCalendar } = require('@googleapis/calendar');
const commons = require('../../google-commons');
const { pollEvents } = require('../lib');

// Google API client & helpers resolving to the response body for convenience
const calendar = googleCalendar('v3');
const listEvents = (params, options) => calendar.events.list(params, options).then(res => res.data);

// Shared fetch: one page of events for a calendar. Both tick() and test() go through this so
// the emitted item shape stays identical. `updatedMin` is optional (test() omits the baseline).
async function getEvents(context, { calendarId, updatedMin, nextPageToken, requestOptions } = {}) {

    const payload = {
        auth: commons.getOauth2Client(context.auth),
        userId: 'me',
        quotaUser: context.auth.userId,
        calendarId: calendarId,
        orderBy: 'updated',
        singleEvents: false,    // treat recurring events as one
        showDeleted: false,
        maxResults: 30,
        ...(updatedMin ? { updatedMin } : {}),
        ...(nextPageToken ? { pageToken: nextPageToken } : {})
    };

    const data = await listEvents(payload, requestOptions);
    const { nextPageToken: responsePageToken, items } = data;
    return { nextPageToken: responsePageToken, items: items || [] };
}

/**
 * Component for event creation on google calendar
 * @extends {Component}
 */
module.exports = {

    async tick(context) {

        const { calendarId } = context.properties;

        // Locked, bounded and resumable paging - see lib.js (issue #2838).
        await pollEvents(context, {
            getPage: options => getEvents(context, { calendarId, ...options }),
            filter: (item, since) => item.created > since,
            emit: item => context.sendJson(Object.assign({ calendarId: calendarId }, item), 'out')
        });
    },

    // Flow Test Mode: emit one realistic event without starting the flow. Uses the same
    // events.list fetch and `{ calendarId, ...event }` shape as tick(); skips the `since`
    // baseline (which filters out everything on the first poll) and picks the most recently
    // created event so a real item is returned.
    async test(context) {

        const { calendarId } = context.properties;

        const { items } = await getEvents(context, { calendarId });
        const sample = items
            .slice()
            .sort((a, b) => new Date(b.created) - new Date(a.created))[0];
        if (!sample) {
            throw new Error('No events to use as test data.');
        }
        return context.sendJson(Object.assign({ calendarId: calendarId }, sample), 'out');
    }
};

