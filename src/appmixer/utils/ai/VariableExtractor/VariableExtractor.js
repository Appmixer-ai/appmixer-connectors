'use strict';

const path = require('path');

const TEXT_EXTENSIONS = ['.txt', '.md', '.csv', '.json', '.xml', '.html'];
const DATA_TYPES = ['string', 'number', 'boolean'];

// The output is one object whose fields are the variables the user defines in Output Variables, so there
// is no fixed set of properties: they are built at runtime by buildJsonSchema() and offered to the designer
// by getOutputPortOptions().
const ITEM_SCHEMA = {
    type: 'object',
    properties: {}
};

module.exports = {

    ITEM_SCHEMA,

    receive: async function(context) {

        const { text, file, outputVariables } = context.messages.in.content;

        const jsonSchema = this.buildJsonSchema(context, outputVariables);

        if (context.properties.generateOutputPortOptions) {
            return this.getOutputPortOptions(context, jsonSchema);
        }

        if (!Object.keys(jsonSchema.properties).length) {
            throw new context.CancelError('Define at least one variable in Output Variables.');
        }

        if (!text && !file) {
            throw new context.CancelError('Either Text or File is required.');
        }

        const apiKey = context.config.apiKey;

        if (!apiKey) {
            throw new context.CancelError('Missing \'apiKey\' system setting of the appmixer.utils.ai module pointing to OpenAI. Please provide it in the Connector Configuration section of the Appmixer Backoffice.');
        }

        const content = text || await this.loadTextFile(context, file);

        const url = 'https://api.openai.com/v1/chat/completions';
        const { data } = await context.httpRequest.post(url, {
            model: context.config.VariableExtractorModel || 'gpt-4o',
            messages: [
                {
                    role: 'system',
                    content: 'You are an expert at structured data extraction. You will be given unstructured text and should extract the values of the requested variables from it.',
                    name: 'system'
                },
                {
                    role: 'user',
                    content,
                    name: 'user'
                }
            ],
            response_format: {
                type: 'json_schema',
                json_schema: {
                    name: 'variable_extraction',
                    strict: true,
                    schema: jsonSchema
                }
            }
        }, {
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            }
        });

        const message = data?.choices?.[0]?.message;
        if (!message || message.refusal || !message.content) {
            throw new context.CancelError(`The model did not return the variables: ${message?.refusal || 'empty response'}`);
        }

        let json;
        try {
            json = JSON.parse(message.content);
        } catch (error) {
            throw new context.CancelError(`The model returned invalid JSON: ${error.message}`);
        }

        return context.sendJson(json, 'out');
    },

    loadTextFile: async function(context, fileId) {

        const fileInfo = await context.getFileInfo(fileId);
        const ext = path.extname(fileInfo.filename || '').toLowerCase();
        const contentType = fileInfo.contentType || '';

        if (!contentType.startsWith('text/') && !TEXT_EXTENSIONS.includes(ext)) {
            throw new context.CancelError(
                `Unsupported file type: ${contentType || ext || 'unknown'}. Please provide a text-based file.`
            );
        }

        const fileContent = await context.loadFile(fileId);
        return fileContent.toString('utf-8');
    },

    getOutputPortOptions: function(context, jsonSchema) {

        const options = Object.keys(jsonSchema.properties).map(name => ({
            value: name,
            label: name,
            schema: { type: jsonSchema.properties[name].type }
        }));

        return context.sendJson(options, 'out');
    },

    buildJsonSchema: function(context, outputVariables) {

        let variables = outputVariables;
        if (typeof variables === 'string') {
            try {
                variables = JSON.parse(variables);
            } catch (error) {
                throw new context.CancelError(`Invalid Output Variables: ${error.message}`);
            }
        }

        const properties = {};
        const required = [];

        (variables?.ADD || []).forEach(variable => {
            const name = typeof variable?.name === 'string' ? variable.name.trim() : '';
            if (!name) {
                return;
            }
            if (properties[name]) {
                throw new context.CancelError(
                    `Duplicate variable name found: '${name}'. All variable names must be unique.`
                );
            }
            const type = variable.dataType || 'string';
            if (!DATA_TYPES.includes(type)) {
                throw new context.CancelError(`Unsupported data type '${type}' of variable '${name}'.`);
            }
            properties[name] = { type };
            required.push(name);
        });

        return {
            type: 'object',
            properties,
            required,
            additionalProperties: false
        };
    }
};
