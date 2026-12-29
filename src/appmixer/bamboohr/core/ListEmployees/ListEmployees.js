'use strict';

const lib = require('../../lib');

// GET /api/v1/employees - https://documentation.bamboohr.com/reference/list-employees
// Private source of the Employee ID pickers: one request, the first 2500 employees by last name.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
const PARAMS = { 'page[limit]': 2500, sort: 'lastName' };

module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, '/api/v1/employees', PARAMS)
                : (await lib.request(context, { path: '/api/v1/employees', params: PARAMS })).data;
            const items = (data && Array.isArray(data.data) ? data.data : [])
                .filter(employee => employee && employee.employeeId !== undefined && employee.employeeId !== null)
                .map(employee => lib.withoutNulls({
                    employeeId: String(employee.employeeId),
                    firstName: employee.firstName,
                    lastName: employee.lastName,
                    preferredName: employee.preferredName,
                    jobTitleName: employee.jobTitleName,
                    status: employee.status
                }));
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListEmployees picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => {
            const name = [item.preferredName || item.firstName, item.lastName].filter(Boolean).join(' ')
                || `Employee ${item.employeeId}`;
            const inactive = item.status && item.status.toLowerCase() !== 'active' ? item.status : null;
            const details = [item.jobTitleName, inactive].filter(Boolean);
            return {
                label: `${name}${details.length ? ' · ' + details.join(' · ') : ''} (ID ${item.employeeId})`,
                value: item.employeeId
            };
        });
    }
};
