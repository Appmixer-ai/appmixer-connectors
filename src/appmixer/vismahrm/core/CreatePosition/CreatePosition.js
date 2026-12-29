'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        return lib.runWrite(context, {
            submit: async () => {
                const input = context.messages.in.content;
                const id = lib.requireId(context, input.employeeId, 'Employee ID');
                if (lib.isEmpty(input.positionStart)) {
                    throw new context.CancelError('Position Start is required!');
                }
                const response = await lib.request(context, {
                    method: 'POST',
                    path: '/employees/' + id + '/positions',
                    data: lib.buildPosition(context, input),
                    write: true
                });
                return { response, echo: { employeeId: decodeURIComponent(id) } };
            },
            finish: async (job, { employeeId }) => {
                const positionId = lib.jobArtifactId(job);
                if (!positionId) {
                    throw new context.CancelError('Visma finished the job but returned no position ID. '
                        + 'Do not run the step again: check the positions with Find Positions.');
                }
                const record = await lib.getPositionOutput(context, employeeId, positionId);
                return context.sendJson({ ...record, warnings: lib.jobWarnings(job) }, 'out');
            }
        });
    }
};
