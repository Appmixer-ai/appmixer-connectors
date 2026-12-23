'use strict';

// lib.js accepts only an Okta org hostname (*.okta.com, *.oktapreview.com, …) and sends the
// API token nowhere else.
module.exports = {
    auth: { domain: 'kv-test.okta.com' }
};
