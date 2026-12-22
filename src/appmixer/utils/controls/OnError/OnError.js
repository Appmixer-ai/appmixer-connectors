'use strict';

async function* fetchErrorsGenerator(context, lock, limit, logId = null, lastGridTimestamp = null, size = 100) {

    let remainingLimit = limit;

    while (remainingLimit > 0) {

        const pageSize = Math.min(remainingLimit, size);
        const qs = {
            size: pageSize,
            query: 'severity:error',
            flowId: context.flowId,
            sort: ['_id:asc', 'gridTimestamp:asc']
        };

        if (logId && lastGridTimestamp) {
            qs.searchAfter = [logId, lastGridTimestamp];
        }

        let result;
        try {
            result = await context.callAppmixer({
                endPoint: '/logs',
                method: 'GET',
                qs
            });
        } catch (err) {
            // A failing /logs call is not an error of the flow this trigger watches: do not
            // throw it (it would show up as an error of this component). Stop this tick; the
            // saved position stays, so the next tick continues from there.
            await context.log({
                step: 'logs-request-failed',
                message: 'Reading the flow logs failed, retrying on the next tick.',
                error: err?.message
            });
            break;
        }

        if (result?.hits?.length > 0) {

            try {
                await lock.extend(parseInt(context.config.lockTTL, 10) || 1000 * 60 * 2);
            } catch (err) {
                // The lock expired or was taken over: stop this tick without an error. Every
                // sent page is already saved, so the next tick continues from there.
                await context.log({
                    step: 'lock-extend-failed',
                    message: 'Could not extend the error processing lock, continuing on the next tick.',
                    error: err?.message
                });
                break;
            }
            yield result.hits;
            remainingLimit -= result.hits.length;
            const lastHit = result.hits[result.hits.length - 1];
            logId = lastHit['_id'];
            lastGridTimestamp = lastHit.gridTimestamp;
        } else {
            break; // No more logs to fetch
        }
    }
}

// Errors logged by this OnError component itself are not errors of the watched flow: sending
// them out would fire the flow's error notifications for a problem of the trigger (and of
// older versions that still threw on a failing tick).
function withoutOwnErrors(context, errors) {

    return errors.filter(err => !err.componentId || err.componentId !== context.componentId);
}

// Adds labels to errors for better identification
function addLabels(context, errors) {

    return errors.map(err => ({
        ...err,
        flowName: context.flowInfo.flowName,
        componentLabel: err.componentId ? (context.flowDescriptor[err.componentId]?.label || err.componentType?.split('.')[3]) : undefined
    }));
}

module.exports = {

    async tick(context) {

        const lockName = `errorProcessingLock-${context.componentId}`; // Define a unique lock name
        let lock;
        try {
            lock = await context.lock(lockName, { ttl: context.config.lockTTL || 1000 * 60 * 5, maxRetryCount: 0 });
        } catch (err) {
            // The previous tick still processes errors (it holds the lock). That is not an error
            // of the flow: skip this tick, the running one or the next one picks up new errors.
            await context.log({
                step: 'lock-busy',
                message: 'The previous tick is still processing errors, skipping this tick.',
                error: err?.message
            });
            return;
        }
        try {
            const { lastLogId, gridTimestamp } = context.state;
            const limit = context.properties.limit
                ? Math.min(parseInt(context.properties.limit), parseInt(context.config.limit) || Infinity)
                : parseInt(context.config.limit) || 1000;

            for await (const batch of fetchErrorsGenerator(context, lock, limit, lastLogId, gridTimestamp)) {
                if (batch.length > 0) {

                    // Process and send the errors to outport
                    const flowErrors = withoutOwnErrors(context, batch);
                    if (flowErrors.length > 0) {
                        await context.sendArray(addLabels(context, flowErrors), 'out');
                    }

                    // Update state with the _id of the last log in the page
                    const newLastLogId = batch[batch.length - 1]['_id'];
                    const newGridTimestamp = batch[batch.length - 1]['gridTimestamp'];
                    await context.saveState({ lastLogId: newLastLogId, gridTimestamp: newGridTimestamp });
                }
            }
        } finally {
            if (lock) {
                // Release the lock when done
                lock.unlock();
            }
        }
    },

    async test(context) {

        // Polling-with-source: reuse the same error-log query and addLabels() mapping
        // tick() uses, but fetch only the newest matching error for this flow. No lock,
        // no state read/write.
        const result = await context.callAppmixer({
            endPoint: '/logs',
            method: 'GET',
            qs: {
                size: 10,
                query: 'severity:error',
                flowId: context.flowId,
                sort: ['_id:desc', 'gridTimestamp:desc']
            }
        });

        const hits = withoutOwnErrors(context, result?.hits || []).slice(0, 1);
        if (!hits.length) {
            throw new Error('No recent errors in this flow to use as test data.');
        }

        const [error] = addLabels(context, hits);
        return context.sendJson(error, 'out');
    }
};
