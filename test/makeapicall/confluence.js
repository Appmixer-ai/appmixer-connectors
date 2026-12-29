'use strict';

// lib.js accepts only a UUID cloud id (auth.js requestProfileInfo) before it becomes part of the
// https://api.atlassian.com/ex/confluence/{cloudId} URL the token is sent to.
module.exports = {
    profileInfo: { cloudId: '00000000-0000-4000-8000-00000000c0de' }
};
