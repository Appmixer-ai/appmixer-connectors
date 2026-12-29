'use strict';

const lib = require('../../lib');

/**
 * GET /companySettings with the values active today. Payment information (company bank accounts) and
 * accounting settings are not output. The Employee API has no company name.
 */
const toCompanySettings = (settings, day = lib.today()) => {

    const contact = settings.contactInformation || {};
    const person = settings.contactPerson || {};
    const company = settings.companyInformation || {};
    const features = settings.features || {};
    return lib.compact({
        tenantId: settings.tenantId,
        companyStartDate: company.companyStartDate,
        normalHoursExHolidays: lib.activeValue(company.normalHoursExHolidays, day),
        proRataMethod: lib.activeValue(company.proRataMethod, day),
        contactInformation: lib.compact({
            streetName: contact.streetName,
            zipCode: contact.zipCode,
            cityName: contact.cityName,
            countryCode: contact.countryCode,
            phone: contact.phone
        }),
        contactPerson: lib.compact({
            firstName: person.firstName,
            lastName: person.lastName,
            email: person.email,
            phone: person.phone
        }),
        features: lib.compact({
            automaticallyPrefillEmployeeIds: features.automaticallyPrefillEmployeeIds,
            showEmployeeImportOption: features.showEmployeeImportOption,
            mergedCompaniesIncluded: features.mergedCompaniesIncluded,
            setOfAccount: features.setOfAccount,
            allowAccountSelfEditing: features.allowAccountSelfEditing
        })
    });
};

module.exports = {

    toCompanySettings,

    async receive(context) {

        const { data } = await lib.request(context, { path: '/companySettings' });
        return context.sendJson(toCompanySettings(lib.parseBody(data) || {}), 'out');
    }
};
