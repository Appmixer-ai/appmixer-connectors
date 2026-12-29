'use strict';

// Environment is a select (production | staging); lib.js refuses any other value, so the
// token placeholder would never reach a request.
module.exports = {
    auth: { environment: 'production' }
};
