'use strict';

const lib = require('../../lib');

// The output contract of ONE lead. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'created_at'],
    properties: {
        id: {
            type: 'integer',
            title: 'Lead ID',
            example: 284596
        },
        email: {
            type: 'string',
            title: 'Email',
            example: 'alexis@reddit.com'
        },
        first_name: {
            type: 'string',
            title: 'First Name',
            example: 'Alexis'
        },
        last_name: {
            type: 'string',
            title: 'Last Name',
            example: 'Ohanian'
        },
        position: {
            type: 'string',
            title: 'Position',
            example: 'Cofounder'
        },
        company: {
            type: 'string',
            title: 'Company',
            example: 'Reddit'
        },
        company_industry: {
            type: 'string',
            title: 'Company Industry',
            example: 'Internet & Telecom'
        },
        company_size: {
            type: 'string',
            title: 'Company Size',
            example: '201-500 employees'
        },
        confidence_score: {
            type: 'integer',
            title: 'Confidence Score',
            example: 97
        },
        website: {
            type: 'string',
            title: 'Website',
            example: 'reddit.com'
        },
        country_code: {
            type: 'string',
            title: 'Country Code',
            example: 'US'
        },
        source: {
            type: 'string',
            title: 'Source',
            example: 'Appmixer'
        },
        department: {
            type: 'string',
            title: 'Department',
            example: 'executive'
        },
        linkedin_url: {
            type: 'string',
            title: 'LinkedIn URL',
            example: 'https://www.linkedin.com/in/alexisohanian'
        },
        phone_number: {
            type: 'string',
            title: 'Phone Number',
            example: '+1 415 555 0100'
        },
        twitter: {
            type: 'string',
            title: 'Twitter',
            example: 'alexisohanian'
        },
        sync_status: {
            type: 'string',
            title: 'Sync Status',
            example: 'success'
        },
        notes: {
            type: 'string',
            title: 'Notes',
            example: 'Met at SaaStr.'
        },
        sending_status: {
            type: 'string',
            title: 'Sending Status',
            example: 'sent'
        },
        last_activity_at: {
            type: 'string',
            title: 'Last Activity At',
            example: '2026-11-20 09:14:03 UTC'
        },
        last_contacted_at: {
            type: 'string',
            title: 'Last Contacted At',
            example: '2026-11-18 08:00:00 UTC'
        },
        verification: {
            type: 'object',
            title: 'Verification',
            properties: {
                date: {
                    type: 'string',
                    title: 'Verification.Date',
                    example: '2026-11-20'
                },
                status: {
                    type: 'string',
                    title: 'Verification.Status',
                    example: 'valid'
                }
            }
        },
        leads_list: {
            type: 'object',
            title: 'Leads List',
            properties: {
                id: {
                    type: 'integer',
                    title: 'Leads List.ID',
                    example: 1
                },
                name: {
                    type: 'string',
                    title: 'Leads List.Name',
                    example: 'My leads list'
                },
                leads_count: {
                    type: 'integer',
                    title: 'Leads List.Leads Count',
                    example: 42
                }
            }
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-11-20 12:00:00 UTC'
        },
        created_by: {
            type: 'integer',
            title: 'Created By',
            example: 1
        },
        lead_tags: {
            type: 'array',
            title: 'Lead Tags',
            items: {
                type: 'object',
                properties: {
                    id: {
                        type: 'integer',
                        title: 'ID',
                        example: 7
                    },
                    name: {
                        type: 'string',
                        title: 'Name',
                        example: 'Hot'
                    },
                    color: {
                        type: 'string',
                        title: 'Color',
                        example: 'EF4444'
                    }
                }
            },
            example: [
                {
                    id: 7,
                    name: 'Hot',
                    color: 'EF4444'
                }
            ]
        }
    }
};

// GET /leads returns at most 1000 leads per page.
const PAGE_SIZE = 1000;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            query,
            leadsListId,
            email,
            firstName,
            lastName,
            company,
            position,
            website,
            verificationStatus,
            sendingStatus,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Leads',
                value: 'result'
            });
        }

        // One page, newest first; Find does not page further.
        const { leads } = await lib.requestLeads(context, lib.compact({
            query,
            leads_list_id: leadsListId,
            email,
            first_name: firstName,
            last_name: lastName,
            company,
            position,
            website,
            verification_status: verificationStatus
                ? lib.normalizeMultiselectInput(verificationStatus, context, 'Verification Status')
                : undefined,
            sending_status: sendingStatus
                ? lib.normalizeMultiselectInput(sendingStatus, context, 'Sending Status')
                : undefined,
            limit: PAGE_SIZE
        }));

        if (leads.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: leads });
    }
};
