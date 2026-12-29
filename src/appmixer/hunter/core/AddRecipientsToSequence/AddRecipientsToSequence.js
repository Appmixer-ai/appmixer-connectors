'use strict';

const lib = require('../../lib');

const MAX_RECIPIENTS = 50;

module.exports = {

    async receive(context) {

        const { sequenceId, emails, leadIds } = context.messages.in.content;
        if (!sequenceId) {
            throw new context.CancelError('Sequence is required!');
        }

        const emailList = lib.splitList(emails);
        const leadIdList = lib.splitList(leadIds).map(id => {
            const number = Number(id);
            if (!Number.isInteger(number)) {
                throw new context.CancelError('Lead IDs must be numbers, got "' + id + '".');
            }
            return number;
        });
        if (!emailList.length && !leadIdList.length) {
            throw new context.CancelError('Emails or Lead IDs is required!');
        }
        if (emailList.length > MAX_RECIPIENTS || leadIdList.length > MAX_RECIPIENTS) {
            throw new context.CancelError('Hunter accepts at most 50 emails and 50 lead IDs per call.');
        }

        const body = await lib.request(context, {
            method: 'POST',
            path: '/campaigns/' + encodeURIComponent(sequenceId) + '/recipients',
            data: lib.compact({ emails: emailList, lead_ids: leadIdList })
        });
        const data = body.data || {};
        return context.sendJson({
            sequence_id: String(sequenceId),
            recipients_added: data.recipients_added || 0,
            // null when nothing was skipped
            skipped_recipients: data.skipped_recipients || []
        }, 'out');
    }
};
