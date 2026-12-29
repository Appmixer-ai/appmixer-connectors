'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { domain, company, type, seniority, department, limit } = context.messages.in.content;

        if (!domain && !company) {
            throw new context.CancelError('Domain or Company is required!');
        }

        const seniorities = seniority ? lib.normalizeMultiselectInput(seniority, context, 'Seniority') : [];
        const departments = department ? lib.normalizeMultiselectInput(department, context, 'Department') : [];

        const body = await lib.request(context, {
            path: '/domain-search',
            params: lib.compact({
                domain,
                company,
                type,
                // Hunter takes several values comma-delimited.
                seniority: seniorities.join(','),
                department: departments.join(','),
                limit: limit || 10
            })
        });

        const data = body.data || {};
        const meta = body.meta || {};
        return context.sendJson({
            domain: data.domain,
            organization: data.organization,
            pattern: data.pattern,
            accept_all: data.accept_all,
            disposable: data.disposable,
            webmail: data.webmail,
            results: meta.results,
            emails: data.emails || []
        }, 'out');
    }
};
