'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { planId } = context.messages.in.content;

        if (!planId) {
            throw new context.CancelError('Plan is required!');
        }

        await lib.deleteWithEtag(context, `/planner/plans/${encodeURIComponent(planId)}`);

        return context.sendJson({}, 'out');
    }
};
