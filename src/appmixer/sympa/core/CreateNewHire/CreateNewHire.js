'use strict';

const lib = require('../../lib');

// POST /api/{NewHire interface} with "@odata.type" set to the interface name.
// Sympa answers 204 without a body and a Location header such as GenericNewHire(50378539).
module.exports = {

    async receive(context) {

        const input = context.messages.in.content;

        const name = lib.requireInterface(context, input.interfaceName);
        const candidateId = lib.requireKey(context, input.candidateId, 'Candidate ID');
        if (!input.givenFirstNames || !String(input.givenFirstNames).trim()) {
            throw new context.CancelError('Given First Names is required!');
        }
        if (!input.surname || !String(input.surname).trim()) {
            throw new context.CancelError('Surname is required!');
        }

        const fields = lib.newHireFields(context, { ...input, candidateId });
        delete fields['@odata.type'];
        // OData readers expect the type annotation before the properties.
        const body = { '@odata.type': name, ...fields };

        const response = await lib.request(context, { method: 'POST', path: `/${name}`, data: body });
        const location = lib.locationOf(response);

        return context.sendJson({
            candidateId: lib.parseLocationKey(location) || candidateId,
            location
        }, 'out');
    }
};
