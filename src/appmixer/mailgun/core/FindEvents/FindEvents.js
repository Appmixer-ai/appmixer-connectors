'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = lib.EVENT_SCHEMA;

// The Events API returns at most 300 events per page.
const PAGE_SIZE = 300;

/**
 * The time range of the query, newest first. Mailgun traverses from `begin` to `end`; a begin
 * later than the end reads backwards in time, and without an end `ascending=no` does the same.
 */
const timeRange = (context, from, until) => {

    const begin = lib.toEpochSeconds(context, from, 'From Date');
    const end = lib.toEpochSeconds(context, until, 'To Date');
    if (begin !== undefined && end !== undefined && begin > end) {
        throw new context.CancelError('From Date must be before To Date.');
    }
    if (begin !== undefined) {
        return { begin: end !== undefined ? end : Math.floor(Date.now() / 1000), end: begin, ascending: 'no' };
    }
    if (end !== undefined) {
        return { begin: end, ascending: 'no' };
    }
    return { ascending: 'no' };
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            domain, event, severity, recipient, from, subject, messageId, tags,
            fromDate, toDate, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Events', value: 'result' });
        }

        if (lib.isEmpty(domain)) {
            throw new context.CancelError('Domain is required!');
        }

        const params = lib.compact({
            event,
            severity,
            recipient,
            from,
            subject,
            // Send returns the ID in angle brackets, the filter takes it without them.
            'message-id': lib.isEmpty(messageId) ? undefined : String(messageId).trim().replace(/^<|>$/g, ''),
            tags,
            ...timeRange(context, fromDate, toDate),
            limit: PAGE_SIZE
        });

        const records = await lib.getEvents(context, domain, params);
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
