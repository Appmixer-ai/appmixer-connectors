'use strict';

// Region is a select (us | eu | ap) that picks the Cloudinary data center; lib.js refuses any
// other value so the API secret is never sent elsewhere.
module.exports = {
    auth: { region: 'us' }
};
