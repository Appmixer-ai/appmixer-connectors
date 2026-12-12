'use strict';

const lib = require('../../lib');

// A private dynamic source for workspace fields: GET /v1/workspaces (not paginated), cached.
module.exports = lib.listSource(async () => ({ path: '/v1/workspaces', params: {} }));
