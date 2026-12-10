'use strict';

const lib = require('../../lib');

// Active employees (one page of up to 200) for the Manager and Employee ID inspector fields. Only the
// ID, the number and the current name leave the component.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, 'employees:active', async () => {
            const { employees } = await lib.getEmployeesPage(context, { onlyActive: true });
            const day = lib.today();
            return employees.map(employee => {
                const record = lib.toEmployeeRecord(employee, day);
                return lib.compact({
                    id: record.id,
                    number: record.number,
                    name: [record.firstName, record.lastName].filter(Boolean).join(' ')
                });
            });
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({
            label: (item.name || item.id) + (item.number ? ' (' + item.number + ')' : ''),
            value: item.id
        }));
    }
};
