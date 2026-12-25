'use strict';

// DATEV refuses any environment other than "sandbox" or "production", and pins the path to an API
// name (/accounting-clients/...) because it sends the token to <api name>.api.datev.de.
module.exports = {
    config: { environment: 'sandbox' },
    url: '/accounting-clients/v2/kv-test'
};
