'use strict';

const lib = require('../../lib');

module.exports = {

    ...lib.simpleWebhookTrigger(() => ['message']),

    async test(context) {

        throw new context.CancelError('Channex documents no API to read past guest messages of a property as a webhook event. Start the flow and send a message as a guest of a Booking.com, Expedia or Airbnb booking to see a real event.');
    }
};
