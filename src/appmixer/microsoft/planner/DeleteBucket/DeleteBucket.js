'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { bucketId } = context.messages.in.content;

        if (!bucketId) {
            throw new context.CancelError('Bucket is required!');
        }

        await lib.deleteWithEtag(context, `/planner/buckets/${encodeURIComponent(bucketId)}`);

        return context.sendJson({}, 'out');
    }
};
