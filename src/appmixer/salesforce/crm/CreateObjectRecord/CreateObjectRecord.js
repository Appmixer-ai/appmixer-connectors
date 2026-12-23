const commons = require('../lib');
const _ = require('lodash');

module.exports = {

    async receive(context) {

        if (context.properties.generateInspector) {
            return generateInspector(context);
        }

        const {
            json,
            rawJson,
            objectName,
            runAssignmentRules
        } = context.messages.in.content;

        let objectRecord;

        if (rawJson) {
            try {
                objectRecord = JSON.parse(json);
            } catch (e) {
                throw new context.CancelError(`The input JSON is invalid: ${json}`);
            }
        } else {
            objectRecord = _.omit(context.messages.in.content, ['objectName', 'rawJson', 'runAssignmentRules']);
        }

        await context.log({ stage: 'creating object ', objectRecord });
        const createRecordRs = await commons.api.createObject(context, {
            objectName,
            json: objectRecord,
            // Assignment rules run on create unless the 'Run assignment rules' toggle is turned off.
            headers: commons.assignmentRuleHeaders(objectName, runAssignmentRules, true)
        });

        return context.sendJson({ objectName, ...createRecordRs }, 'out');
    }
};

async function generateInspector(context) {

    const {
        objectName,
        rawJson
    } = context.properties;

    const required = ['objectName'];
    if (rawJson) {
        required.push('json');
    }
    const schema = {
        type: 'object',
        properties: {
            objectName: { type: 'string' },
            rawJson: { type: 'boolean' },
            json: { type: 'string' },
            runAssignmentRules: { type: 'boolean' }
        },
        required
    };

    let fieldsInputs = {};

    if (objectName && !rawJson) {

        const fields = await commons.api.getObjectFields(context, { objectName, cache: true });

        fieldsInputs = fields.reduce((res, item, index) => {

            if (item.createable) {
                res[item.name] = {
                    index: index + 5,
                    type: 'text',
                    name: item.name,
                    label: item.name,
                    tooltip: item.label || item.name
                };
            }
            return res;
        }, {});

    }

    const inputs = {

        objectName: {
            label: 'Object Name',
            index: 1,
            type: 'select',
            source: {
                url: '/component/appmixer/salesforce/crm/ListObjects?outPort=out',
                data: {
                    'transform': './transformers#toSelectArray',
                    properties: {
                        onlyCreateable: true
                    }
                }
            },
            tooltip: 'Select object name.'
        },
        rawJson: {
            type: 'toggle',
            label: 'Input as raw JSON.',
            defaultValue: false,
            tooltip: 'Enable the toggle to set the input to raw JSON.',
            index: 3
        },
        json: {
            type: 'text',
            label: 'JSON',
            tooltip: 'The JSON representation of the object to create.',
            when: { 'eq': { './rawJson': true } },
            index: 4
        },

        ...fieldsInputs
    };

    if (commons.supportsAssignmentRules(objectName)) {
        inputs.runAssignmentRules = {
            type: 'toggle',
            label: 'Run assignment rules',
            defaultValue: true,
            tooltip: 'When on (default), Salesforce runs the org\'s active assignment rules on the new record, ' +
                'which can set its owner (for example, assign a new Case to a queue). Turn off to keep the owner ' +
                'given in the input or the connected user. Applies to Account, Case and Lead.',
            index: 2
        };
    }

    return context.sendJson({
        schema,
        inputs
    }, 'out');
}

