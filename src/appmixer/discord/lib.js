'use strict';

// Shared helpers for the Discord components added in 1.2.0. The older components still
// call the API inline; new ones go through apiRequest() so the base URL, the bot token
// and the audit-log header live in one place.

const generated = require('./lib.generated');

const API_BASE = 'https://discord.com/api/v10';
// Discord epoch (2015-01-01T00:00:00.000Z), used to build snowflakes from timestamps.
const DISCORD_EPOCH = 1420070400000n;

/**
 * Call the Discord REST API as the connector's bot.
 * @param {object} context
 * @param {{ method?: string, path: string, params?: object, data?: object, reason?: string }} options
 * @returns {Promise<object>} the httpRequest response
 */
async function apiRequest(context, { method = 'GET', path, params, data, reason }) {

    const headers = { 'Authorization': `Bot ${context.config.botToken}` };
    if (reason) {
        // https://discord.com/developers/docs/resources/audit-log#audit-log-entry-object
        headers['X-Audit-Log-Reason'] = encodeURIComponent(reason);
    }
    return context.httpRequest({ method, url: `${API_BASE}${path}`, headers, params, data });
}

/** The guild the account was connected to. */
function guildId(context) {

    return context.auth.profileInfo.guildId;
}

/**
 * A snowflake for a point in time, usable as a before/after cursor.
 * @param {number} ms - Unix time in milliseconds
 * @returns {string}
 */
function snowflakeFromTime(ms) {

    return ((BigInt(ms) - DISCORD_EPOCH) << 22n).toString();
}

/** Compare two snowflakes (strings of up to 20 digits) numerically. */
function compareSnowflakes(a, b) {

    const x = BigInt(a);
    const y = BigInt(b);
    return x < y ? -1 : (x > y ? 1 : 0);
}

/**
 * Parse the Embeds input: a JSON array of embed objects, or one embed object.
 * @param {object} context
 * @param {string|object|object[]} value
 * @returns {object[]|undefined}
 */
function parseEmbeds(context, value) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    let embeds = value;
    if (typeof embeds === 'string') {
        try {
            embeds = JSON.parse(embeds);
        } catch (err) {
            throw new context.CancelError('Embeds must be valid JSON: an array of embed objects, or one embed object.');
        }
    }
    if (embeds && !Array.isArray(embeds) && typeof embeds === 'object') {
        embeds = [embeds];
    }
    if (!Array.isArray(embeds) || embeds.some(embed => !embed || typeof embed !== 'object' || Array.isArray(embed))) {
        throw new context.CancelError('Embeds must be an array of embed objects, or one embed object.');
    }
    if (embeds.length > 10) {
        throw new context.CancelError('Discord accepts at most 10 embeds per message.');
    }
    return embeds.length ? embeds : undefined;
}

/**
 * Send a message to a channel (guild channel, thread or DM channel).
 * @param {object} context
 * @param {string} channelId
 * @param {{ content?: string, embeds?: object[] }} body
 */
async function createMessage(context, channelId, { content, embeds }) {

    if (!content && !embeds) {
        throw new context.CancelError('Content or Embeds is required!');
    }
    // https://discord.com/developers/docs/resources/message#create-message
    const { data } = await apiRequest(context, {
        method: 'POST',
        path: `/channels/${channelId}/messages`,
        data: { content: content || undefined, embeds }
    });
    return data;
}

/**
 * One page of channel messages, newest first (Discord's order).
 * @param {object} context
 * @param {string} channelId
 * @param {{ before?: string, after?: string, around?: string, limit?: number }} query
 * @returns {Promise<object[]>}
 */
async function listMessages(context, channelId, { before, after, around, limit = 100 } = {}) {

    // https://discord.com/developers/docs/resources/message#get-channel-messages
    const { data } = await apiRequest(context, {
        path: `/channels/${channelId}/messages`,
        params: { before: before || undefined, after: after || undefined, around: around || undefined, limit }
    });
    return Array.isArray(data) ? data : [];
}

/**
 * Read a stored file as an image data URI (Discord "image data").
 * @param {object} context
 * @param {string} fileId
 * @returns {Promise<string>}
 */
async function fileToImageData(context, fileId) {

    const info = await context.getFileInfo(fileId);
    const contentType = info?.contentType || info?.metadata?.contentType;
    if (!contentType || !/^image\/(png|jpe?g|gif|webp)$/.test(contentType)) {
        throw new context.CancelError('Image must be a PNG, JPEG, GIF or WebP file.');
    }
    const buffer = await context.loadFile(fileId);
    return `data:${contentType};base64,${Buffer.from(buffer).toString('base64')}`;
}

module.exports = {
    ...generated,
    API_BASE,
    apiRequest,
    guildId,
    snowflakeFromTime,
    compareSnowflakes,
    parseEmbeds,
    createMessage,
    listMessages,
    fileToImageData
};
