'use strict';

const lib = require('../../lib');

/**
 * Set the value of a typed list entry (emails, phones): the Business entry is changed, or added.
 */
const upsertBusiness = (list, key, value) => {

    const items = Array.isArray(list) ? list.map(item => ({ ...item })) : [];
    const found = items.find(item => item && item.type === 'Business');
    if (found) {
        found[key] = value;
    } else {
        items.push({ type: 'Business', [key]: value });
    }
    return items;
};

/**
 * The inputs the user set (empty = unchanged).
 */
const readChanges = (context, input) => {

    const changes = lib.compact({
        number: lib.textInput(input.number),
        firstName: lib.textInput(input.firstName),
        lastName: lib.textInput(input.lastName),
        dateOfBirth: lib.toDate(context, input.dateOfBirth, 'Date Of Birth'),
        email: lib.textInput(input.email),
        phone: lib.textInput(input.phone),
        streetName: lib.textInput(input.streetName),
        zipCode: lib.textInput(input.zipCode),
        cityName: lib.textInput(input.cityName),
        countryCode: lib.textInput(input.countryCode) ? lib.textInput(input.countryCode).toUpperCase() : undefined,
        payslipInEnglish: lib.booleanInput(input.payslipInEnglish),
        printPayslip: lib.booleanInput(input.printPayslip)
    });
    if (!Object.keys(changes).length) {
        throw new context.CancelError('Set at least one field to change.');
    }
    return changes;
};

/**
 * The PUT body: the record as Visma returned it (without its read-only properties), with only the
 * changed fields replaced. PUT overwrites the whole record, so everything else (person IDs, bank
 * accounts, tax, relatives) goes back unchanged. The name is corrected on the name active today.
 */
const mergeEmployee = (employee, changes, day = lib.today()) => {

    const body = lib.withoutKeys(employee, lib.EMPLOYEE_READ_ONLY);
    if (changes.number !== undefined) body.number = changes.number;
    if (changes.firstName !== undefined || changes.lastName !== undefined) {
        const names = Array.isArray(body.personNames) ? body.personNames.map(item => ({ ...item })) : [];
        let name = lib.activeEntry(names, day) || names[names.length - 1];
        if (!name) {
            name = {};
            names.push(name);
        }
        if (changes.firstName !== undefined) name.firstName = changes.firstName;
        if (changes.lastName !== undefined) name.lastName = changes.lastName;
        body.personNames = names;
    }
    if (changes.dateOfBirth !== undefined) body.dateOfBirth = changes.dateOfBirth;
    if (changes.email !== undefined) body.emails = upsertBusiness(body.emails, 'address', changes.email);
    if (changes.phone !== undefined) body.phones = upsertBusiness(body.phones, 'number', changes.phone);
    const address = lib.compact({
        streetName: changes.streetName,
        zipCode: changes.zipCode,
        cityName: changes.cityName,
        countryCode: changes.countryCode
    });
    if (Object.keys(address).length) body.address = { ...(body.address || {}), ...address };
    if (changes.payslipInEnglish !== undefined) body.payslipInEnglish = changes.payslipInEnglish;
    if (changes.printPayslip !== undefined) body.printPayslip = changes.printPayslip;
    return body;
};

module.exports = {

    mergeEmployee,

    async receive(context) {

        return lib.runWrite(context, {
            submit: async () => {
                const input = context.messages.in.content;
                const id = lib.requireId(context, input.employeeId, 'Employee ID');
                const changes = readChanges(context, input);
                const day = lib.today();
                const response = await lib.replaceWithEtag(context, '/employees/' + id,
                    employee => mergeEmployee(employee, changes, day));
                return { response, echo: { employeeId: decodeURIComponent(id) } };
            },
            finish: async (job, { employeeId }) => {
                const employee = await lib.getEmployee(context, employeeId);
                if (!employee) {
                    throw new context.CancelError('Employee ' + employeeId + ' not found after the update.');
                }
                return context.sendJson({ ...lib.toEmployeeRecord(employee), warnings: lib.jobWarnings(job) }, 'out');
            }
        });
    }
};
