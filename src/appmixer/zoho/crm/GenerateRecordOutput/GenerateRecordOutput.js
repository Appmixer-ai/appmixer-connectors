'use strict';

const lib = require('../lib');
const records = require('../records');

/**
 * Source of the output ports that carry records: the variables of the selected module, custom
 * fields included. It is a component of its own because Module is a required input of the record
 * components and the engine refuses a source call without it, for example when the module comes
 * from a variable. Here it is optional; without it only the fields every record has are offered.
 */
module.exports = {

    async receive(context) {

        const { module: moduleName, outputType } = context.messages.in.content;

        const properties = outputType === 'file' ? {} : await records.recordProperties(context, moduleName);
        if (outputType) {
            return lib.getOutputPortOptions(context, outputType, properties, { label: 'Records', value: 'result' });
        }

        const options = Object.entries(properties).map(([value, { title, ...schema }]) => {
            return { label: title, value, schema };
        });
        return context.sendJson(options, 'out');
    }
};
