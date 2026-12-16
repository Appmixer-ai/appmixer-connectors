'use strict';

const lib = require('../../lib');

const PERSON_ID_TYPES = ['NationalID', 'DNumber'];

/**
 * The salary payment method: cash, or a Norwegian bank account. The account number is sent, never
 * output or logged.
 */
const paymentMethod = (context, paymentType, bankAccount) => {

    const type = lib.textInput(paymentType);
    if (!type) {
        return undefined;
    }
    if (type === 'cash') {
        return { paymentType: 'cash' };
    }
    if (type === 'bank') {
        const account = lib.textInput(bankAccount);
        if (!account) {
            throw new context.CancelError('Bank Account is required when the salary is paid to a bank account.');
        }
        return { paymentType: 'bank', internationalBankAccount: false, localBankAccount: account };
    }
    throw new context.CancelError('Salary Payment must be cash or bank.');
};

/**
 * The body of POST /employees/withPosition. Visma validates the record in the job and reports missing
 * mandatory fields there (https://github.com/visma-net/employee-public-api-docs/blob/main/FAQ.md#minimal-set-of-mandatory-fields-for-post-employeeswithposition);
 * the connector checks only what it needs to build the body.
 */
const buildEmployee = (context, input) => {

    const {
        number, firstName, lastName, isDraft, personIdType, personId, dateOfBirth, email, phone,
        streetName, zipCode, cityName, countryCode, paymentType, bankAccount, positionStart
    } = input;

    if (!lib.textInput(firstName)) {
        throw new context.CancelError('First Name is required!');
    }
    if (!lib.textInput(lastName)) {
        throw new context.CancelError('Last Name is required!');
    }
    const draft = lib.flag(isDraft);
    if (!draft && lib.isEmpty(positionStart)) {
        throw new context.CancelError('Position Start is required! Only a draft employee can be created without a position.');
    }
    const idType = lib.textInput(personIdType) || 'NationalID';
    if (!PERSON_ID_TYPES.includes(idType)) {
        throw new context.CancelError('Person ID Type must be NationalID or DNumber.');
    }
    const id = lib.textInput(personId);
    const address = lib.compact({
        streetName: lib.textInput(streetName),
        zipCode: lib.textInput(zipCode),
        cityName: lib.textInput(cityName),
        countryCode: lib.textInput(countryCode) ? lib.textInput(countryCode).toUpperCase() : undefined
    });

    return lib.compact({
        number: lib.textInput(number),
        isDraft: draft ? true : undefined,
        personNames: [{ firstName: lib.textInput(firstName), lastName: lib.textInput(lastName) }],
        personIds: id ? [{ typeOfId: idType, id }] : undefined,
        dateOfBirth: lib.toDate(context, dateOfBirth, 'Date Of Birth'),
        emails: lib.textInput(email) ? [{ type: 'Business', address: lib.textInput(email) }] : undefined,
        phones: lib.textInput(phone) ? [{ type: 'Business', number: lib.textInput(phone) }] : undefined,
        address: Object.keys(address).length ? address : undefined,
        salaryPaymentMethod: paymentMethod(context, paymentType, bankAccount),
        positions: lib.isEmpty(positionStart) ? undefined : [lib.buildPosition(context, input)]
    });
};

module.exports = {

    buildEmployee,

    async receive(context) {

        return lib.runWrite(context, {
            submit: async () => {
                const data = buildEmployee(context, context.messages.in.content);
                const response = await lib.request(context, {
                    method: 'POST',
                    path: '/employees/withPosition',
                    data,
                    write: true
                });
                return { response };
            },
            finish: async (job) => {
                const id = lib.jobArtifactId(job);
                if (!id) {
                    throw new context.CancelError('Visma finished the job but returned no employee ID.');
                }
                const employee = await lib.getEmployee(context, id);
                if (!employee) {
                    throw new context.CancelError('Employee ' + id + ' was created, but Visma does not return it. '
                        + 'Do not run the step again: read it later with Get Employee.');
                }
                return context.sendJson({ ...lib.toEmployeeRecord(employee), warnings: lib.jobWarnings(job) }, 'out');
            }
        });
    }
};
