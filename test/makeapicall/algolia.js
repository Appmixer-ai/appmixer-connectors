'use strict';

// The Application ID becomes the API host ({appId}.algolia.net); lib.js accepts letters and
// digits only, so the "kv-test" placeholder (with a dash) is refused before any request.
module.exports = {
    auth: { applicationId: 'KVTEST1' }
};
