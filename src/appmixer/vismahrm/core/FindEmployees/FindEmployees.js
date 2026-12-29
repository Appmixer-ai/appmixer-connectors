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
 * dimension value or tag), tax unit, email, employee number, name, external ID. They are applied to every
 * page the Visma filters return, so a group is complete however large the company is (up to MAX_SCAN_PAGES).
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

        const params = lib.compact({
            onlyActive: onlyActive === false || onlyActive === 'false' ? undefined : true,
            includeDrafts: includeDrafts === true || includeDrafts === 'true' ? true : undefined,
            manager: lib.isEmpty(managerId) ? undefined : String(managerId).trim(),
            fromLastChangedDate: lib.toDate(context, changedSince, 'Changed Since')
        });
        const filters = { dimension, dimensionValue, tagId, taxUnitId, email, employeeNumber, name, externalId };
        const filteredInConnector = Object.values(filters).some(value => !lib.isEmpty(value));
        const pageSize = lib.pageSizeProperty(context);

        let employees;
        if (filteredInConnector || params.manager) {
            // The API cannot filter by group, tax unit, email, number, name or external ID, so one page
            // would silently miss matching employees: read every page the Visma filters return. A
            // manager's team is a group too (C10 imports all of it), so it is read completely as well.
            const all = await lib.getAllEmployees(context, params, { pageSize });
            if (all.truncated) {
                throw new context.CancelError(
                    'More than ' + lib.MAX_SCAN_PAGES * pageSize + ' employees match the Visma filters, '
                    + 'so the group, tax unit, email, number, name and external ID filters cannot be applied to all of them. '
                    + 'Narrow the Visma filters (Only Active, Manager, Changed Since).');
            }
            employees = all.employees;
        } else {
            // No group: one page of up to 200 employees (the API maximum), as the description says.
            ({ employees } = await lib.getEmployeesPage(context, params, { pageSize }));
        }

        const day = lib.today();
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
