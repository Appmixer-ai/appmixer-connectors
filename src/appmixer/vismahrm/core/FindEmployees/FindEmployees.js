'use strict';

const lib = require('../../lib');

// The respondent fields of one employee (lib.toEmployeeRecord). Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'isDraft',
        'isActive',
        'accountingDimensions',
        'tagIds',
        'externalIds'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Employee ID',
            example: '08fbc0c8-6913-4d9e-8850-22ba8bd85406'
        },
        number: {
            type: 'string',
            title: 'Employee Number',
            example: '001'
        },
        isDraft: {
            type: 'boolean',
            title: 'Is Draft',
            example: false
        },
        firstName: {
            type: 'string',
            title: 'First Name',
            example: 'Kari'
        },
        lastName: {
            type: 'string',
            title: 'Last Name',
            example: 'Nordmann'
        },
        email: {
            type: 'string',
            title: 'Email',
            example: 'kari.nordmann@example.no'
        },
        positionId: {
            type: 'string',
            title: 'Position ID',
            example: '608ef0b3-b4c3-4eed-8885-b81c68c16434'
        },
        isActive: {
            type: 'boolean',
            title: 'Is Active',
            example: true
        },
        employmentStart: {
            type: 'string',
            title: 'Employment Start',
            example: '2021-03-01'
        },
        employmentEnd: {
            type: 'string',
            title: 'Employment End',
            example: '2026-12-31'
        },
        typeOfWork: {
            type: 'string',
            title: 'Type Of Work Code',
            example: '2511101'
        },
        taxUnitId: {
            type: 'string',
            title: 'Tax Unit ID',
            example: '808ef0b3-b4c3-4eed-8885-b81c68c16436'
        },
        managerId: {
            type: 'string',
            title: 'Manager ID',
            example: '5d2f8a3e-1c4b-4f6a-9e7d-2b3c4d5e6f70'
        },
        accountingDimensions: {
            type: 'array',
            title: 'Accounting Dimensions',
            items: {
                type: 'object',
                properties: {
                    dimension: {
                        type: 'string',
                        title: 'Dimension',
                        example: 'Avdeling'
                    },
                    value: {
                        type: 'string',
                        title: 'Value',
                        example: '200'
                    }
                }
            },
            example: [
                {
                    dimension: 'Avdeling',
                    value: '200'
                }
            ]
        },
        tagIds: {
            type: 'array',
            title: 'Tag IDs',
            items: {
                type: 'string'
            },
            example: [
                '808ef0b3-b4c3-4eed-8885-b81c68c16436'
            ]
        },
        city: {
            type: 'string',
            title: 'City',
            example: 'Oslo'
        },
        countryCode: {
            type: 'string',
            title: 'Country Code',
            example: 'NO'
        },
        payslipInEnglish: {
            type: 'boolean',
            title: 'Payslip In English',
            example: false
        },
        externalIds: {
            type: 'array',
            title: 'External IDs',
            items: {
                type: 'object',
                properties: {
                    key: {
                        type: 'string',
                        title: 'Key',
                        example: 'LegacyEmployeeId'
                    },
                    value: {
                        type: 'string',
                        title: 'Value',
                        example: 'E-1001'
                    }
                }
            },
            example: [
                {
                    key: 'LegacyEmployeeId',
                    value: 'E-1001'
                }
            ]
        },
        lastChange: {
            type: 'string',
            title: 'Last Change',
            example: '2026-12-01T08:30:00Z'
        }
    }
};

const lower = (value) => String(value).trim().toLowerCase();

/**
 * The filters the Employee API does not offer, applied to the page in the connector: group (accounting
 * dimension value or tag), tax unit, email, employee number, name, external ID.
 */
const matches = (record, employee, filters) => {

    const { dimension, dimensionValue, tagId, taxUnitId, email, employeeNumber, name, externalId } = filters;
    if (!lib.isEmpty(dimension) || !lib.isEmpty(dimensionValue)) {
        const found = (record.accountingDimensions || []).some(item =>
            (lib.isEmpty(dimension) || item.dimension === String(dimension).trim())
            && (lib.isEmpty(dimensionValue) || item.value === String(dimensionValue).trim()));
        if (!found) return false;
    }
    if (!lib.isEmpty(tagId) && !(record.tagIds || []).includes(String(tagId).trim())) {
        return false;
    }
    if (!lib.isEmpty(taxUnitId) && record.taxUnitId !== String(taxUnitId).trim()) {
        return false;
    }
    if (!lib.isEmpty(email)) {
        const addresses = (employee.emails || []).map(item => item && item.address).filter(Boolean).map(lower);
        if (!addresses.includes(lower(email))) return false;
    }
    if (!lib.isEmpty(employeeNumber) && String(record.number || '') !== String(employeeNumber).trim()) {
        return false;
    }
    if (!lib.isEmpty(name)) {
        const fullName = lower([record.firstName, record.lastName].filter(Boolean).join(' '));
        if (!fullName.includes(lower(name))) return false;
    }
    if (!lib.isEmpty(externalId)) {
        const wanted = String(externalId).trim();
        if (!(record.externalIds || []).some(item => String(item.value) === wanted)) return false;
    }
    return true;
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            onlyActive = true,
            includeDrafts = false,
            managerId,
            changedSince,
            dimension,
            dimensionValue,
            tagId,
            taxUnitId,
            email,
            employeeNumber,
            name,
            externalId,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Employees',
                value: 'result'
            });
        }

        // One page of up to 200 employees (the API maximum), positions embedded: the component
        // description tells users to narrow the Visma filters instead of paging through the company.
        const params = lib.compact({
            onlyActive: onlyActive === false || onlyActive === 'false' ? undefined : true,
            includeDrafts: includeDrafts === true || includeDrafts === 'true' ? true : undefined,
            manager: lib.isEmpty(managerId) ? undefined : String(managerId).trim(),
            fromLastChangedDate: lib.toDate(context, changedSince, 'Changed Since')
        });
        const { employees } = await lib.getEmployeesPage(context, params);

        const day = lib.today();
        const filters = { dimension, dimensionValue, tagId, taxUnitId, email, employeeNumber, name, externalId };
        const records = [];
        for (const employee of employees) {
            const record = lib.toEmployeeRecord(employee, day);
            if (matches(record, employee, filters)) {
                records.push(record);
            }
        }

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
