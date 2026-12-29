'use strict';

// Visma HR refuses an account whose tenant is not in tenantKeys of the service configuration with
// its connection key (at least 16 characters; lib.js assertTenantEntitled).
module.exports = {
    auth: { tenantId: 'kv-test-tenant', connectionKey: 'kv-test-connection-key' },
    config: {
        clientId: 'kv-test',
        clientSecret: 'kv-test',
        tenantKeys: JSON.stringify({ 'kv-test-tenant': 'kv-test-connection-key' })
    },
    // It exchanges the app's client credentials and the tenant for an access token first (Visma Connect).
    responses: [{
        method: 'POST',
        url: 'https://connect.visma.com/connect/token',
        response: { status: 200, data: { access_token: 'kv-test-token', token_type: 'Bearer', expires_in: 3600 } }
    }]
};
