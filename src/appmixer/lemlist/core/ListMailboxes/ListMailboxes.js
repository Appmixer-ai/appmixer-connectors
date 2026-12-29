'use strict';

const lib = require('../../lib');

// A private dynamic source for the Mailbox field of Send Email: the email mailboxes of the team's
// senders (GET /senders, not paginated), cached, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const data = context.properties.isSource
                ? await lib.getCached(context, '/senders')
                : (await lib.apiRequest(context, { path: '/senders' })).data;
            const senders = (data && data.data && data.data.senders) || [];
            const items = [];
            for (const sender of senders) {
                for (const channel of (sender.channels || [])) {
                    if (channel.type === 'email') {
                        items.push({
                            id: channel.id,
                            label: channel.label,
                            userId: sender.userId,
                            userName: sender.name
                        });
                    }
                }
            }
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({
            label: (item.label || item.id) + (item.userName ? ' (' + item.userName + ')' : ''),
            value: item.id
        }));
    }
};
