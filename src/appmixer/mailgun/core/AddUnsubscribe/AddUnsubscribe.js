'use strict';

const lib = require('../../lib');

// POST /v3/{domain_name}/unsubscribes with a single record as form data.
module.exports = {

    async receive(context) {

        const { domain, address, tag } = context.messages.in.content;
        const domainSegment = lib.requireSegment(context, domain, 'Domain');

        if (lib.isEmpty(address)) {
            throw new context.CancelError('Address is required!');
        }

        const unsubscribeTag = lib.isEmpty(tag) ? '*' : String(tag).trim();
        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v3/' + domainSegment + '/unsubscribes',
            multipart: { address, tag: unsubscribeTag }
        });
        return context.sendJson({
            address: String(address).trim(),
            tag: unsubscribeTag,
            message: data && data.message
        }, 'out');
    }
};
