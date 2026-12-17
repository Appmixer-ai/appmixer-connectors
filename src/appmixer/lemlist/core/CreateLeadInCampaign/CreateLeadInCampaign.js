'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            campaignId, email, linkedinUrl, firstName, lastName, companyName, companyDomain, jobTitle, phone,
            icebreaker, timezone, contactOwner, customVariables, updateStrategy,
            deduplicate, findEmail, verifyEmail, findPhone, linkedinEnrichment
        } = context.messages.in.content;

        if (!campaignId) {
            throw new context.CancelError('Campaign is required!');
        }
        if (!email && !linkedinUrl) {
            throw new context.CancelError('Email or LinkedIn URL is required!');
        }

        const body = {
            ...lib.parseJsonObject(context, customVariables, 'Custom Variables'),
            ...lib.compact({
                email, linkedinUrl, firstName, lastName, companyName, companyDomain, jobTitle, phone,
                icebreaker, timezone, contactOwner
            })
        };

        let data;
        try {
            ({ data } = await lib.apiRequest(context, {
                method: 'POST',
                path: '/campaigns/' + lib.segment(campaignId) + '/leads/',
                params: {
                    updateStrategy,
                    deduplicate: deduplicate ? true : undefined,
                    findEmail: findEmail ? true : undefined,
                    verifyEmail: verifyEmail ? true : undefined,
                    findPhone: findPhone ? true : undefined,
                    linkedinEnrichment: linkedinEnrichment ? true : undefined
                },
                data: body
            }));
        } catch (err) {
            // Create Lead never updates: a contact already in the campaign is refused with
            // 409 LEAD_ALREADY_IN_CAMPAIGN (400 before December 1, 2026).
            const status = err.response && err.response.status;
            const alreadyIn = /already in (the|this) campaign|LEAD_ALREADY_IN_CAMPAIGN/i.test(lib.errorText(err));
            if ((status === 409 || status === 400) && alreadyIn) {
                throw new context.CancelError('The lead is already in this campaign. Use Update Lead in Campaign to change it.');
            }
            throw err;
        }

        return context.sendJson(data, 'out');
    }
};
