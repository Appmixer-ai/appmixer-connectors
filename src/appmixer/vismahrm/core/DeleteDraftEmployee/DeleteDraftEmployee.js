'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        return lib.runWrite(context, {
            submit: async () => {
                const id = lib.requireId(context, context.messages.in.content.employeeId, 'Employee ID');
                const path = '/employees/' + id;
                // DELETE needs the ETag in If-Match, like PUT. 412 (changed meanwhile): read again, once.
                for (let attempt = 0; ; attempt++) {
                    let current;
                    try {
                        current = await lib.readWithEtag(context, path);
                    } catch (err) {
                        if (err.status === 404) {
                            throw new context.CancelError('Employee ' + decodeURIComponent(id) + ' not found.');
                        }
                        throw err;
                    }
                    if (current.body.isDraft !== true) {
                        throw new context.CancelError('Employee ' + decodeURIComponent(id)
                            + ' is not a draft: Visma deletes only draft employees.');
                    }
                    if (lib.isEmpty(current.etag)) {
                        throw new context.CancelError('Visma returned no ETag for the employee, so it cannot be deleted safely.');
                    }
                    try {
                        const response = await lib.request(context, {
                            method: 'DELETE',
                            path,
                            headers: { 'If-Match': current.etag },
                            write: true
                        });
                        // The spec documents a 202 without a job link for DELETE: follow the job when
                        // Visma sends one, otherwise the deletion is done.
                        return { response, optional: true };
                    } catch (err) {
                        if (err.status === 412 && attempt === 0) {
                            continue;
                        }
                        throw err;
                    }
                }
            },
            finish: async () => context.sendJson({}, 'out')
        });
    }
};
