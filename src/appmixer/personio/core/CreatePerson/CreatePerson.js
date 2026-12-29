'use strict';

const lib = require('../../lib');

/**
 * The employment of the new person, or undefined when no employment field is set (Personio then
 * creates the person with a default employment).
 */
const buildEmployment = (context, input) => {

    const ref = (value) => (lib.isEmpty(value) ? undefined : { id: String(value).trim() });
    const orgUnits = [];
    if (!lib.isEmpty(input.departmentId)) {
        orgUnits.push({ type: 'department', id: String(input.departmentId).trim() });
    }
    if (!lib.isEmpty(input.teamId)) {
        orgUnits.push({ type: 'team', id: String(input.teamId).trim() });
    }
    let weeklyWorkingHours;
    if (!lib.isEmpty(input.weeklyWorkingHours)) {
        weeklyWorkingHours = Number(input.weeklyWorkingHours);
        if (!Number.isFinite(weeklyWorkingHours) || weeklyWorkingHours < 0) {
            throw new context.CancelError('Weekly Working Hours must be a positive number.');
        }
    }
    const employment = lib.compact({
        position: lib.isEmpty(input.positionTitle) ? undefined : { title: String(input.positionTitle) },
        employment_start_date: lib.toDate(context, input.employmentStartDate, 'Hire Date'),
        status: input.employmentStatus,
        type: input.employmentType,
        supervisor: ref(input.supervisorId),
        office: ref(input.officeId),
        legal_entity: ref(input.legalEntityId),
        org_units: orgUnits.length ? orgUnits : undefined,
        cost_centers: lib.isEmpty(input.costCenterId)
            ? undefined
            : [{ id: String(input.costCenterId).trim(), weight: 100 }],
        weekly_working_hours: weeklyWorkingHours
    });
    return Object.keys(employment).length ? employment : undefined;
};

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        if (lib.isEmpty(input.firstName)) {
            throw new context.CancelError('First Name is required!');
        }
        if (lib.isEmpty(input.lastName)) {
            throw new context.CancelError('Last Name is required!');
        }

        const employment = buildEmployment(context, input);
        const body = lib.compact({
            first_name: String(input.firstName),
            last_name: String(input.lastName),
            email: lib.isEmpty(input.email) ? undefined : String(input.email).trim(),
            preferred_name: input.preferredName,
            gender: input.gender,
            language_code: input.languageCode,
            custom_attributes: lib.toCustomAttributes(context, input.customAttributes),
            employments: employment ? [employment] : undefined
        });

        const { data } = await lib.request(context, { method: 'POST', path: '/v2/persons', data: body });
        const employments = (data && Array.isArray(data.employments)) ? data.employments : [];
        return context.sendJson(lib.compact({
            id: String(data.id),
            employmentId: employments[0] && !lib.isEmpty(employments[0].id) ? String(employments[0].id) : undefined
        }), 'out');
    }
};
