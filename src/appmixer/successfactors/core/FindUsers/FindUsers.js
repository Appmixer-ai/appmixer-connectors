'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/User - the platform user, present on every tenant (with or without Employee
// Central). One page of up to 1000 users, most recently modified first.
const PAGE_SIZE = lib.MAX_PAGE_SIZE;

const ITEM_SCHEMA = schemas.user;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            email,
            firstName,
            lastName,
            department,
            managerId,
            includeInactive,
            modifiedSince,
            filter,
            additionalFields,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Users', value: 'result' });
        }

        const conditions = [
            email ? `email eq ${lib.quote(email)}` : null,
            firstName ? `firstName eq ${lib.quote(firstName)}` : null,
            lastName ? `lastName eq ${lib.quote(lastName)}` : null,
            department ? `department eq ${lib.quote(department)}` : null,
            managerId ? `manager/userId eq ${lib.quote(managerId)}` : null,
            includeInactive ? lib.ALL_USER_STATUSES_FILTER : null,
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeOffsetLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'User', {
            ...lib.userQuery(context, additionalFields),
            filter: lib.andFilters(...conditions),
            orderby: 'lastModifiedDateTime desc',
            top: PAGE_SIZE
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.mapUser) });
    }
};
