'use strict';

const eachDelay = require('./EachDelay');
const eachSequential = require('./EachSequential');
const eachTracked = require('./EachTracked');
const continuityScope = require('./continuityScope');

function parseVariable(listVariable) {

    const re = new RegExp(/{{{(.*?)}}}/g);
    return re.exec(listVariable)[1];
}

/**
 * Returns input transformation config (lambda)
 * @param {Object} componentConfig
 * @return {Object|null}
 */
function getInputConfig(componentConfig) {

    try {
        for (let senderId in componentConfig) {
            const senderConfig = componentConfig[senderId];
            for (let senderPort in senderConfig) {
                if (senderConfig.hasOwnProperty(senderPort)) {
                    return {
                        listVariable: `{{{${Object.values(senderConfig[senderPort]?.modifiers?.list)[0].variable}}}}`,
                        senderId: senderId,
                        senderPort: senderPort,
                        modifiers: Object.values(senderConfig[senderPort]?.modifiers?.list)[0].functions || []
                    };
                }
            }
        }
    } catch (err) {
        // The Each input has to be a `list`. And it has to be a list defined by a variable. In all other cases
        // return null
        return null;
    }

    return null;
}

const generateOutputPortOptions = async function(context) {

    const componentConfig = context.flowDescriptor[context.componentId].config?.transform['in'] || {};
    const inputConfig = getInputConfig(componentConfig);

    if (inputConfig) {
        if (!inputConfig.modifiers.length) {
            const [, componentId, port, ...rootVariableParts] = parseVariable(inputConfig.listVariable)
                .split('.');
            const allProperties = await context.loadOutputSchemaProperties(componentId);
            const portProperties = allProperties[port];

            const basePath = `${port}.${rootVariableParts.join('.')}`;
            const variableProperties = portProperties.filter(prop => {
                return prop.path.startsWith(basePath) && prop.path !== basePath;
            });

            // Exclude properties that have a subproperty parent that is an array, since those wouldn't be accesible
            const arrayFilteredProperties = variableProperties.filter(prop => {
                const hasArrayParent = variableProperties.some(varProp => {
                    const isParent = prop.path.startsWith(varProp.path) && prop.path !== varProp.path;
                    if (!isParent) {
                        return false;
                    }

                    return varProp.type === 'array';
                });
                return !hasArrayParent;
            });

            const mappedProperties = arrayFilteredProperties.map(prop => {
                const fallbackLabel = prop.path.replace(basePath, 'item');
                const value = prop.path.replace(basePath, 'value');
                return { label: prop.label || fallbackLabel, value };
            });

            return context.sendJson([
                ...mappedProperties,
                { label: 'Index', value: 'index' },
                { label: 'Value', value: 'value' },
                { label: 'Items Count', value: 'count' },
                { label: 'Correlation ID', value: 'correlationId' }
            ], 'item');
        }
    }

    return context.sendJson([
        { label: 'Index', value: 'index' },
        { label: 'Value', value: 'value' },
        { label: 'Items Count', value: 'count' },
        { label: 'Correlation ID', value: 'correlationId' }
    ], 'item');
};

/**
 * The list to iterate. Nothing to iterate (null, undefined, an empty string, JSON 'null') is an empty
 * list. Any other value that is not an array (or a JSON array string) is an error: a silent 'done' with
 * count 0 hid a wrong variable mapping.
 * @param {Object} context - Appmixer context
 * @param {*} list
 * @returns {Array}
 */
const getItemsList = function(context, list) {
    if (typeof list === 'string') {
        if (list.trim() === '') {
            return [];
        }
        // Try to parse string as JSON.
        try {
            list = JSON.parse(list);
        } catch (error) {
            throw new context.CancelError(
                'Property \'list\' should be array or well formed JSON array string. ' +
                'In case of CSV string, use modifier \'Split\' to create an Array.',
                error
            );
        }
    }

    if (list === null || list === undefined) {
        return [];
    }

    if (!Array.isArray(list)) {
        const type = typeof list === 'object' ? 'an object' : `a ${typeof list}`;
        throw new context.CancelError(
            `Property 'list' must be an array or a JSON array string, but it is ${type}. ` +
            'Select a list variable, or use a modifier (e.g. \'Split\') to turn the value into an array.'
        );
    }

    return list;
};

/**
 * The validated delay in milliseconds.
 * @param {Object} context - Appmixer context
 * @returns {number}
 */
function getDelay(context) {

    // The inspector is numeric, but a transform/lambda can feed any value (a non-numeric string, an
    // object, ...). An invalid delay must be rejected here: otherwise it flows into the delayed path as
    // a NaN/negative batch size, producing empty batches that never advance the index and re-schedule
    // timeouts forever.
    const rawDelay = context.messages.in.content.delay;
    const delay = (rawDelay == null || rawDelay === '') ? 0 : Number(rawDelay);
    if (!Number.isFinite(delay) || delay < 0) {
        throw new context.CancelError('Property \'delay\' must be a non-negative number (milliseconds).');
    }
    return delay;
}


/**
 * Handle the `in` message: start the loop.
 * @param {Object} context - Appmixer context
 */
async function startLoop(context) {

    // Validate the delay before the list, as before.
    const delay = getDelay(context);
    let list = getItemsList(context, context.messages.in.content.list);

    // Use context.id as the Each<->JoinEach pairing correlation ID. It is unique per Each
    // execution (so it never collides across runs, including nested Each) yet stays identical
    // when the engine re-delivers this `in` message after an error - so a re-delivered run reuses
    // the SAME correlation ID without generating one or relying on persisted state. Note this is
    // intentionally NOT the message-envelope correlationId (context.messages.in.correlationId),
    // which can be shared across the items of a parent Each and would collide in nested loops.
    const eachCorrelationId = context.id;

    const count = list.length;

    if (eachTracked.isTracked(context)) {
        // A loop ended by a bound Continue Each - see EachTracked.js. Validation above runs first, so
        // an invalid list or delay fails the message before the engine opens a loop.
        return eachTracked.handleStart(context, {
            list,
            delay,
            sequential: !!context.messages.in.content.sequential,
            correlationId: eachCorrelationId
        });
    }

    if (context.messages.in.content.sequential) {
        // Sequential iteration is acknowledgement-driven - see EachSequential.js.
        return eachSequential.handleStart(context, {
            list,
            correlationId: eachCorrelationId,
            count,
            delay,
            itemTimeout: context.messages.in.content.itemTimeout
        });
    }

    if (delay) {
        // Delayed iteration is batched and timeout-driven - see EachDelay.js.
        return eachDelay.handleDelayedStart(context, {
            list,
            correlationId: eachCorrelationId,
            count,
            delay
        });
    }

    // No delay - process all items immediately
    const contextId = context.id;
    const lastSentIndexCache = await context.stateGet(contextId);
    const resumeOffset = lastSentIndexCache?.index || 0;
    if (lastSentIndexCache) {
        list = list.slice(resumeOffset);
    }
    for (let i = 0; i < list.length; i++) {
        const absoluteIndex = i + resumeOffset;
        const listItem = {
            index: absoluteIndex,
            value: list[i],
            count,
            correlationId: eachCorrelationId
        };
        await context.sendJson(listItem, 'item');
        // Persist the ABSOLUTE index so a crash + resume continues from the right place
        // (storing the local loop index here would re-send already-processed items).
        await context.stateSet(contextId, {
            index: absoluteIndex
        });
    }

    await context.sendJson({ count, correlationId: eachCorrelationId, result: [] }, 'done');
    // at this point we will remove the store index. Otherwise, the state would keep growing until it would
    // reach the limit of the document
    return context.stateUnset(contextId);
    // if now the engine crashes, the array and all its items would be sent to the output port again
}

module.exports = {

    async receive(context) {

        const { buildOutPortOptions = false } = context.properties;

        if (context.messages.loop) {
            // An engine-tracked loop: the engine reports an item finished - see EachTracked.js.
            return eachTracked.handleSignal(context);
        }

        if (context.messages.webhook) {
            // ContinueEach acknowledged the item in flight of a sequential Each loop (it calls this
            // component's webhook URL directly, see EachSequential.js).
            return eachSequential.handleAck(context);
        }

        if (context.messages.timeout) {
            if (context.messages.timeout.content?.tracked) {
                // The next batch of an engine-tracked parallel loop with a delay.
                return eachTracked.handleTimeout(context);
            }
            if (context.messages.timeout.content?.sequential) {
                // The item in flight of a sequential Each loop was not acknowledged in time.
                return eachSequential.handleTimeout(context);
            }
            // A scheduled timeout drives the next batch of a delayed Each loop.
            return eachDelay.handleTimeout(context);
        }

        if (buildOutPortOptions) {
            return await generateOutputPortOptions(context);
        }

        if (!context.messages.in.content.sequential || eachTracked.isTracked(context)) {
            // Only an unbound sequential loop is ever woken up on the webhook port, so the continuity
            // scope the engine stored for this message is never read - see continuityScope.js.
            await continuityScope.release(context);
            return startLoop(context);
        }

        try {
            return await startLoop(context);
        } catch (err) {
            if (err instanceof context.CancelError) {
                // A rejected input does not start a loop, nothing will wait for the scope. Any other
                // error is retried by the engine and the retry needs it.
                await continuityScope.release(context);
            }
            throw err;
        }
    }
};
