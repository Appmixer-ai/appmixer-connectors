'use strict';

// The Environment select picks one of Worldline's hosts (lib.js refuses anything else), so the
// placeholder token is not a valid value.
module.exports = {
    auth: { environment: 'test' }
};
