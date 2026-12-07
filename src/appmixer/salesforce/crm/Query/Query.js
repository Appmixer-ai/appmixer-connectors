const commons = require('../lib');

module.exports = {

    async receive(context) {

        const { query, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return getOutputPortOptions(context, outputType);
        }

        const params = {
            q: query
        };

        const { data } = await commons.api.salesForceRq(context, {
            action: `query?${new URLSearchParams(params).toString()}`
        });

        if (data.records && data.records.length) {
            return commons.sendArrayOutput({
                context,
                outputPortName: 'out',
                outputType,
                records: data.records
            });
        } else {

            // no records found
            /* example
            {
                "totalSize": 0,
                "done": true,
                "records": []
              }
             */
            await context.log({ stage: 'Empty result response', response: data });
            return context.sendJson(data, 'emptyResult');
        }
    }
};

// The port source maps only the Output Type, not the query: the engine skips a source whose mapped
// input holds a variable, and most queries have one in WHERE. The record fields therefore cannot be
// offered; One item at a time offers the record as Raw Output.
const getOutputPortOptions = async (context, outputType) => {

    if (outputType === 'object') {
        return context.sendJson([], 'out');
    } else if (outputType === 'array') {
        return context.sendJson([{
            label: 'Result',
            value: 'result',
            schema: { type: 'array', items: { type: 'object' } }
        }], 'out');
    } else {
        // file
        return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
    }
};

