'use strict';

// SuperOffice asks its state endpoint where the tenant's API lives and sends the token only there.
module.exports = {
    config: { environment: 'online' },
    profileInfo: { tenantId: 'Cust12345' },
    responses: [{
        url: /\/api\/state\/Cust12345$/,
        response: { status: 200, data: { IsRunning: true, Api: 'https://online.superoffice.com/Cust12345/api' } }
    }]
};
