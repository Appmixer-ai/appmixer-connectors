'use strict';

// Personio exchanges the Client ID and Secret for an access token first.
module.exports = {
    responses: [{
        method: 'POST',
        url: 'https://api.personio.de/v2/auth/token',
        response: { status: 200, data: { access_token: 'kv-test-token', token_type: 'Bearer', expires_in: 86400 } }
    }]
};
