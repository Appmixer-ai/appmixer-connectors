'use strict';

const lib = require('../../lib');

// GET /api - the OData service document lists the interfaces the API key may use.
// Private source of the Interface pickers. Picker calls (isSource) are cached per credential and
// answer an empty list instead of an error, so the user can still type an interface name.
module.exports = {

    async receive(context) {

        try {
            const items = context.properties.isSource
                ? await lib.listInterfacesCached(context)
                : await lib.listInterfaces(context);
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'interface picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        return lib.interfaceOptions(msg);
    },

    personInterfaces(msg) {

        return lib.interfaceOptions(msg, 'person');
    },

    employmentInterfaces(msg) {

        return lib.interfaceOptions(msg, 'employment');
    },

    organisationInterfaces(msg) {

        return lib.interfaceOptions(msg, 'organisation');
    },

    absencesInterfaces(msg) {

        return lib.interfaceOptions(msg, 'absences');
    },

    newHireInterfaces(msg) {

        return lib.interfaceOptions(msg, 'newHire');
    },

    filesInterfaces(msg) {

        return lib.interfaceOptions(msg, 'files');
    }
};
