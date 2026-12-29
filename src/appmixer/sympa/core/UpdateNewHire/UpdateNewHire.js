'use strict';

const lib = require('../../lib');

// PATCH /api/{NewHire interface}(<Candidate_ID_from_ATS>) with the changed fields; 204 without a body.
// Sympa's example writes the key without quotes: GenericNewHire(50398539).
module.exports = {

    async receive(context) {

        const input = context.messages.in.content;

        const name = lib.requireInterface(context, input.interfaceName);
        const candidateId = lib.requireKey(context, input.candidateId, 'Candidate ID');

        const fields = lib.newHireFields(context, input, { skip: ['candidateId'] });
        delete fields['@odata.type'];
        if (!Object.keys(fields).length) {
            throw new context.CancelError('Fill in at least one field to update.');
        }
        // OData readers expect the type annotation before the properties.
        const body = { '@odata.type': name, ...fields };

        await lib.request(context, {
            method: 'PATCH',
            path: `/${name}(${encodeURIComponent(candidateId)})`,
            data: body
        });

        return context.sendJson({}, 'out');
    }
};
