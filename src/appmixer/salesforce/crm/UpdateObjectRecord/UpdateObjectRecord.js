const commons = require('../lib');
const _ = require('lodash');

module.exports = {

    async receive(context) {

        if (context.properties.generateInspector) {
            return generateInspector(context);
        }

        const {
            id,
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
            objectRecord = _.omit(context.messages.in.content, ['objectName', 'rawJson', 'id', 'runAssignmentRules']);
        }

        await context.log({ stage: 'Updating Object record', objectRecord });

        // '204 No Content' on success
        await commons.api.salesForceRq(context, {
            method: 'PATCH',
            action: `sobjects/${objectName}/${id}`,
            data: JSON.stringify(objectRecord),
            headers: {
                'Content-Type': 'application/json',
                // An automated field update should not change the record's owner: unless the
                // 'Run assignment rules' toggle is on, Account/Case/Lead updates skip assignment rules.
                ...commons.assignmentRuleHeaders(objectName, runAssignmentRules, false)
            }
        });

        return context.sendJson({}, 'out');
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

            // IMPORTANT - we can list properties, which we actually can update
            if (item.updateable) {
                res[item.name] = {
                    index: index + 6,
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
                        onlyUpdateable: true
                    }
                }
            },
            tooltip: 'Select object name.'
        },
        id: {
            type: 'text',
            label: 'Object Id',
            tooltip: 'The identifier of the object. For example, 001R0000005hDFYIA2.',
            index: 2
        },
        rawJson: {
            type: 'toggle',
            label: 'Input as raw JSON.',
            defaultValue: false,
            tooltip: 'Enable the toggle to set the input to raw JSON.',
            index: 4
        },
        json: {
            type: 'text',
            label: 'JSON',
            tooltip: 'The JSON representation of the object to create.',
            when: { 'eq': { './rawJson': true } },
            index: 5
        },

        ...fieldsInputs
    };

    if (commons.supportsAssignmentRules(objectName)) {
        inputs.runAssignmentRules = {
            type: 'toggle',
            label: 'Run assignment rules',
            defaultValue: false,
            tooltip: 'When on, Salesforce runs the org\'s active assignment rules on this update, which can change ' +
                'the record\'s owner (for example, move a Case to a queue). When off (default), the owner is left ' +
                'as it is. Applies to Account, Case and Lead.',
            index: 3
        };
    }

    return context.sendJson({
        schema,
        inputs
    }, 'out');
}
