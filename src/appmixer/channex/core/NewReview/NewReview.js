'use strict';

const lib = require('../../lib');

function events(properties) {

    return properties.includeUpdated ? ['review', 'updated_review'] : ['review'];
}

module.exports = {

    ...lib.simpleWebhookTrigger(events),

    async test(context) {

        // Read-only: the newest review (GET /reviews, newest first), reshaped like a webhook payload.
        const { propertyId } = context.properties;
        const { data } = await lib.apiRequest(context, { path: '/reviews', params: { 'pagination[page]': 1, 'pagination[limit]': 100 } });
        const review = (data.data || []).map(lib.flatten).find(item => !propertyId || item.property_id === propertyId);
        if (!review) {
            throw new context.CancelError('No review yet. Reviews come from Booking.com, Expedia and Airbnb to properties with the Messages & Reviews application.');
        }
        return context.sendJson({ ...review, event: 'review', timestamp: review.inserted_at || review.received_at }, 'out');
    }
};
