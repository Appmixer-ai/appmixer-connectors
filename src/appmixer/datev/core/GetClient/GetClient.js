'use strict';

const lib = require('../../lib');

/**
 * Whether the client has a data service, by its name or by the scope it needs (accounting:clients
 * GET /clients/{client-id}, services[].name and services[].scopes).
 * @param {Array} services
 * @param {string} name
 * @param {string} scope
 * @returns {boolean}
 */
const hasService = (services, name, scope) => services.some(service => service
    && (service.name === name || (Array.isArray(service.scopes) && service.scopes.includes(scope))));

module.exports = {

    hasService,

    async receive(context) {

        const { clientId } = lib.clientIdentity(context);
        const { data } = await lib.apiRequest(context, { api: 'clients', path: '/clients/' + clientId });
        const services = Array.isArray(data && data.services) ? data.services : [];

        return context.sendJson({
            id: data.id,
            name: data.name,
            consultant_number: data.consultant_number,
            client_number: data.client_number,
            services,
            hasBuchungsdatenservice: hasService(services, 'Buchungsdatenservice', 'datev:accounting:extf-files-import'),
            hasBelegbilderservice: hasService(services, 'Belegbilderservice', 'accounting:documents'),
            hasDatenserviceExport: hasService(services, 'Datenservice Export Rechnungswesen', 'datev:accounting:exchange')
        }, 'out');
    }
};
