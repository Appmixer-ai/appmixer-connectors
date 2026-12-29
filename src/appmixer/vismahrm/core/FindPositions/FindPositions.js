'use strict';

const lib = require('../../lib');

// One position (lib.positionOutput). Exported because the out port is dynamic. Salary is never output.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'isActive', 'isCurrent', 'accountingDimensions', 'tagIds'],
    properties: {
        id: { type: 'string', title: 'Position ID', example: '608ef0b3-b4c3-4eed-8885-b81c68c16434' },
        employeeId: { type: 'string', title: 'Employee ID', example: '08fbc0c8-6913-4d9e-8850-22ba8bd85406' },
        isCurrent: { type: 'boolean', title: 'Is Current', example: true },
        isActive: { type: 'boolean', title: 'Is Active', example: true },
        activeStart: { type: 'string', title: 'Start Date', example: '2021-03-01' },
        activeEnd: { type: 'string', title: 'End Date', example: '2026-12-31' },
        typeOfPosition: { type: 'string', title: 'Type Of Position', example: 'Ordinary' },
        employmentForm: { type: 'string', title: 'Employment Form', example: 'fast' },
        typeOfWork: { type: 'string', title: 'Type Of Work Code', example: '2511101' },
        workTimeAgreementId: { type: 'string', title: 'Work Time Agreement ID', example: '0387f476-2471-4816-8b94-cdabb8fe4c21' },
        partTimeFactor: { type: 'number', title: 'Part-Time Factor', example: 100 },
        taxUnitId: { type: 'string', title: 'Tax Unit ID', example: '808ef0b3-b4c3-4eed-8885-b81c68c16436' },
        positionEndReason: { type: 'string', title: 'Position End Reason', example: 'arbeidstakerHarSagtOppSelv' },
        managerId: { type: 'string', title: 'Manager ID', example: '5d2f8a3e-1c4b-4f6a-9e7d-2b3c4d5e6f70' },
        accountingDimensions: {
            type: 'array',
            title: 'Accounting Dimensions',
            items: {
                type: 'object',
                properties: {
                    dimension: { type: 'string', title: 'Dimension', example: 'Avdeling' },
                    value: { type: 'string', title: 'Value', example: '200' }
                }
            },
            example: [{ dimension: 'Avdeling', value: '200' }]
        },
        tagIds: {
            type: 'array',
            title: 'Tag IDs',
            items: { type: 'string' },
            example: ['808ef0b3-b4c3-4eed-8885-b81c68c16436']
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { employeeId, onlyActive = false, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Positions',
                value: 'result'
            });
        }

        const id = lib.requireId(context, employeeId, 'Employee ID');
        let positions;
        try {
            positions = await lib.getPositions(context, decodeURIComponent(id));
        } catch (err) {
            if (err.status === 404) {
                throw new context.CancelError('Employee ' + decodeURIComponent(id) + ' not found.');
            }
            throw err;
        }

        const day = lib.today();
        const records = positions
            .map(position => lib.positionOutput(position, positions, day))
            .filter(record => !lib.flag(onlyActive) || record.isActive)
            .sort((a, b) => String(b.activeStart || '').localeCompare(String(a.activeStart || '')));

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
