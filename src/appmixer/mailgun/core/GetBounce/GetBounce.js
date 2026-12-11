'use strict';

const lib = require('../../lib');

// GET /v3/{domain_name}/bounces/{address}: 404 when the address is not in the bounce list.
module.exports = {

    async receive(context) {

        const { domain, address } = context.messages.in.content;
        if (lib.isEmpty(domain)) {
            throw new context.CancelError('Domain is required!');
        }
        if (lib.isEmpty(address)) {
            throw new context.CancelError('Address is required!');
        }

        const domainSegment = lib.requireSegment(context, domain, 'Domain');
        const addressSegment = lib.requireSegment(context, address, 'Address');

        const { data } = await lib.request(context, { path: '/v3/' + domainSegment + '/bounces/' + addressSegment });
        return context.sendJson(data || {}, 'out');
    }
};
