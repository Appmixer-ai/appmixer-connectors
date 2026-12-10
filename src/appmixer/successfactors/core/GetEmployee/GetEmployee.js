'use strict';

const lib = require('../../lib');

// GET /odata/v2/PerPerson('<personIdExternal>')?$expand=... flattened like Find Employees.
module.exports = {

    async receive(context) {

        const { personIdExternal, asOfDate } = context.messages.in.content;

        if (!personIdExternal) {
            throw new context.CancelError('Person ID is required!');
        }

        const key = encodeURIComponent(lib.quote(String(personIdExternal).trim()));
        const record = await lib.getEntity(context, 'PerPerson', key, {
            expand: lib.EMPLOYEE_EXPAND,
            ...lib.effectiveDating(context, { asOfDate })
        });
        return context.sendJson(lib.mapEmployee(record), 'out');
    }
};
