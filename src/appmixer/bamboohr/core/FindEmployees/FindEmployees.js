'use strict';

const lib = require('../../lib');

// The output contract of one employee of GET /api/v1/employees. Exported because the out port is
// dynamic. Fields named in Additional Fields come on top of these.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['employeeId'],
    properties: {
        employeeId: { type: 'string', title: 'Employee ID', example: '123' },
        firstName: { type: 'string', title: 'First Name', example: 'Ava' },
        lastName: { type: 'string', title: 'Last Name', example: 'Nguyen' },
        preferredName: { type: 'string', title: 'Preferred Name', example: 'Avi' },
        jobTitleName: { type: 'string', title: 'Job Title', example: 'Software Engineer' },
        status: { type: 'string', title: 'Status', example: 'Active' },
        photoUrl: { type: 'string', title: 'Photo URL', example: 'https://acme.bamboohr.com/employees/photos/?h=1a2b3c' },
        _restrictedFields: { type: 'array', title: 'Restricted Fields', items: { type: 'string' }, example: ['payRate'] }
    }
};

// GET /api/v1/employees allows up to 2500 employees per page.
const PAGE_LIMIT = 2500;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            firstName, lastName, workEmail, jobTitle, department, location, status, employeeIds, fields, sort,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Employees',
                value: 'result'
            });
        }

        const filter = lib.compact({
            firstName,
            lastName,
            workEmail,
            jobTitleName: jobTitle,
            departmentName: department,
            locationName: location,
            status
        });
        const params = { 'page[limit]': PAGE_LIMIT, sort: sort || 'lastName' };
        for (const [key, value] of Object.entries(filter)) {
            params[`filter[${key}]`] = value;
        }
        if (employeeIds) {
            const ids = String(employeeIds).split(',').map(id => id.trim()).filter(Boolean)
                .map(id => lib.requireId(context, id, 'Employee IDs'));
            params['filter[ids]'] = ids.join(',');
        }
        if (fields) {
            params.fields = String(fields).split(',').map(field => field.trim()).filter(Boolean).join(',');
        }

        const { data } = await lib.request(context, { path: '/api/v1/employees', params });
        const employees = (data && Array.isArray(data.data) ? data.data : []).map(lib.withoutNulls);

        if (employees.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: employees });
    }
};
