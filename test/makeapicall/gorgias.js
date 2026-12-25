'use strict';

// lib.js accepts only a plain subdomain ("acme" for https://acme.gorgias.com); the placeholder
// would read 'subdomain' as a URL because the name ends in "domain".
module.exports = {
    auth: { subdomain: 'kv-test' }
};
