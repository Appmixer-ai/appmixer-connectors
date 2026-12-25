'use strict';

// The site is the content URL of a Tableau site ("mysite"), not a host: lib.js accepts letters,
// digits, "-" and "_" only. Its name ends with "Url", so the host shapes would be put in it.
module.exports = {
    auth: { siteContentUrl: 'kv-test' },
    // Tableau signs in first and sends the session token, not the account fields.
    responses: [{
        method: 'POST',
        url: /\/api\/[\d.]+\/auth\/signin$/,
        response: { status: 200, data: { credentials: { token: 'kv-test-token', site: { id: 'kv-test-site' }, user: { id: 'kv-test-user' } } } }
    }]
};
