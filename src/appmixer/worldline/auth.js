'use strict';

const crypto = require('crypto');
const lib = require('./lib');

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            environment: {
                type: 'select',
                name: 'Environment',
                tooltip: 'Test uses the pre-production platform (merchant-portal.preprod.worldline-solutions.com), Production the live one. They have separate PSPIDs and keys.',
                options: [
                    { label: 'Test', value: 'test' },
                    { label: 'Production', value: 'production' }
                ]
            },
            merchantId: {
                type: 'text',
                name: 'PSPID',
                tooltip: 'Your merchant ID (PSPID) as shown in the Merchant Portal.'
            },
            apiKeyId: {
                type: 'text',
                name: 'API Key ID',
                tooltip: 'Merchant Portal > Developer > Payment API. A PSPID has one active API key: creating a new one revokes the old one.'
            },
            apiSecret: {
                type: 'password',
                name: 'API Secret',
                tooltip: 'The Secret API Key. The Merchant Portal shows it for 60 seconds only, right after the key is created.'
            },
            webhookKeyId: {
                type: 'text',
                name: 'Webhook Key ID (optional)',
                tooltip: 'Needed only for the triggers. Merchant Portal > Developer > Webhooks > Generate webhooks keys. A new pair revokes the old one immediately, so share the pair with any other system that uses it.'
            },
            webhookSecret: {
                type: 'password',
                name: 'Webhook Secret (optional)',
                tooltip: 'Needed only for the triggers. The Merchant Portal shows it for 60 seconds only.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async context => {

            const { merchantId, environment } = lib.credentials(context);
            return { name: `${merchantId} (${environment})`, merchantId, environment };
        },

        validate: async context => {

            const creds = lib.credentials(context);
            await lib.request(context, creds, { method: 'GET', path: '/services/testconnection' });

            if (context.webhookKeyId || context.webhookSecret) {
                if (!context.webhookKeyId || !context.webhookSecret) {
                    throw new Error('Fill in both the Webhook Key ID and the Webhook Secret, or leave both empty.');
                }
                // The secret is sent hashed the way a webhook is signed, over an empty body.
                const { data } = await lib.request(context, creds, {
                    method: 'POST',
                    path: '/webhooks/validateCredentials',
                    data: {
                        key: context.webhookKeyId,
                        secret: crypto.createHmac('sha256', context.webhookSecret).update('').digest('base64')
                    }
                });
                if (data?.result !== 'Valid') {
                    throw new Error('The Webhook Key ID or Webhook Secret is not valid for this PSPID.');
                }
            }
            return true;
        }
    }
};
