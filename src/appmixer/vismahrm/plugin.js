'use strict';

// One endpoint for the Payroll Webhooks of every tenant (routes.js): the Visma Developer Portal takes one
// callback URL per subscription, not one per flow.
module.exports = async context => {

    require('./routes')(context);
};
