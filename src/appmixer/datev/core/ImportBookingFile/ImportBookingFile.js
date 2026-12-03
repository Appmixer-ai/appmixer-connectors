'use strict';

const lib = require('../../lib');

// accounting:extf-files POST /clients/{client-id}/extf-files/import
// (https://developer.datev.de/en/product-detail/accounting-extf-files/2.0/reference)
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const FILENAME_PATTERN = /^EXTF_.{0,51}\.csv$/;
const REFERENCE_PATTERN = /^[-0-9A-Za-zäöüÄÖÜß_. +?;]{0,254}$/;
const DEFAULT_TIMEOUT_MINUTES = 60;
const MAX_TIMEOUT_MINUTES = 240;

// The OpenAPI document names "succeeded"; the interface requirements page writes "success".
const SUCCESS_RESULTS = ['succeeded', 'success'];

/**
 * The job URL from the Location header of the import. DATEV sends it relative to the server URL
 * (".../platform/v3"); an absolute one must stay on the EXTF API host.
 * @param {object} context
 * @param {string} location
 * @returns {string}
 */
const jobUrl = (context, location) => {

    const base = lib.apiBase(context, 'extf');
    const origin = new URL(base).origin;
    const value = String(location || '').trim();
    if (!value) {
        throw new context.CancelError('DATEV accepted the file but returned no job URL, so its result cannot be checked.');
    }
    const url = /^https?:\/\//i.test(value) ? new URL(value) : new URL(base + (value.startsWith('/') ? '' : '/') + value);
    if (url.origin !== origin) {
        throw new context.CancelError('DATEV returned a job URL on an unexpected host: ' + url.origin);
    }
    return url.toString();
};

/**
 * Seconds of a Retry-After header as milliseconds, floored to the minimum delay Appmixer schedules.
 * @param {*} retryAfter
 * @returns {number}
 */
const pollDelay = (retryAfter) => {

    const seconds = Number(retryAfter);
    return Number.isFinite(seconds) && seconds * 1000 > lib.POLL_INTERVAL_MS ? seconds * 1000 : lib.POLL_INTERVAL_MS;
};

/**
 * DATEV's validation details of a failed job as one message.
 * @param {object} job
 * @returns {string}
 */
const failureMessage = (job) => {

    const details = (job && job.validation_details) || {};
    const parts = ['DATEV rejected the file ' + (job.filename || '') + ' (job ' + job.id + ')'];
    const text = [details.title, details.detail].filter(Boolean).join(': ');
    if (text) {
        parts.push(text);
    }
    const elements = Array.isArray(details.affected_elements) ? details.affected_elements : [];
    if (elements.length) {
        parts.push('Affected: ' + elements.slice(0, 10)
            .map(element => [element.name, element.reason].filter(Boolean).join(' '))
            .join('; ') + (elements.length > 10 ? '; and ' + (elements.length - 10) + ' more' : ''));
    }
    if (details.type && /^https?:\/\//.test(details.type)) {
        parts.push('Help: ' + details.type);
    }
    return parts.join('. ') + '.';
};

const output = (job, echo) => ({
    id: job.id,
    filename: job.filename,
    result: job.result,
    number_of_accounting_records: job.number_of_accounting_records,
    date_from: job.date_from,
    date_to: job.date_to,
    label: job.label,
    reference_id: job.reference_id,
    timestamp: job.timestamp,
    fileId: echo.fileId
});

/**
 * Import a DATEV-Format file and wait for the job result through a continuation chain
 * (context.setTimeout): DATEV offers no callback, and it answers 202 even for a file it will
 * reject, so the status check is mandatory.
 */
module.exports = {

    jobUrl,
    pollDelay,
    failureMessage,

    async receive(context) {

        if (context.messages.timeout) {
            const job = context.messages.timeout.content;
            const { data } = await lib.apiRequest(context, { url: jobUrl(context, job.jobPath) });
            const result = String((data && data.result) || '').toLowerCase();

            if (SUCCESS_RESULTS.includes(result)) {
                return context.sendJson(output(data, job), 'out');
            }
            if (result === 'failed') {
                throw new context.CancelError(failureMessage({ ...data, id: data.id || job.jobId }));
            }
            if (Date.now() >= job.deadline) {
                throw new context.CancelError('DATEV did not finish checking the file ' + job.fileName + ' (job '
                    + job.jobId + ') within ' + job.timeoutMinutes + ' minutes (result: ' + (result || 'unknown') + ').');
            }
            return context.setTimeout(job, lib.POLL_INTERVAL_MS);
        }

        const { fileId, referenceId, timeoutMinutes } = context.messages.in.content;

        if (!fileId) {
            throw new context.CancelError('File is required!');
        }
        const reference = referenceId === undefined || referenceId === null ? '' : String(referenceId);
        if (!REFERENCE_PATTERN.test(reference)) {
            throw new context.CancelError('Reference ID may have at most 254 letters, digits, umlauts, spaces and - _ . + ? ;');
        }

        const fileInfo = await context.getFileInfo(fileId);
        const fileName = (fileInfo && fileInfo.filename) || '';
        if (!FILENAME_PATTERN.test(fileName)) {
            throw new context.CancelError('The file name "' + fileName + '" must start with EXTF_ and end with .csv, '
                + 'with at most 51 characters in between (DATEV requires it).');
        }
        if (fileInfo && fileInfo.length > MAX_FILE_BYTES) {
            throw new context.CancelError('The file is larger than 50 MB, the maximum DATEV accepts.');
        }
        const content = Buffer.from(await context.loadFile(fileId));

        const { clientId } = lib.clientIdentity(context);
        const headers = { 'Content-Type': 'application/octet-stream', 'Filename': fileName };
        if (reference) {
            headers['Reference-Id'] = reference;
        }
        const response = await lib.apiRequest(context, {
            api: 'extf',
            method: 'POST',
            path: '/clients/' + clientId + '/extf-files/import',
            headers,
            data: content,
            maxBodyLength: content.length + 1024
        });

        const responseHeaders = response.headers || {};
        const jobPath = responseHeaders.location || responseHeaders.Location;
        const url = jobUrl(context, jobPath);
        const jobId = decodeURIComponent(new URL(url).pathname.split('/').pop());

        const minutes = Number(timeoutMinutes) > 0
            ? Math.min(Math.floor(Number(timeoutMinutes)), MAX_TIMEOUT_MINUTES)
            : DEFAULT_TIMEOUT_MINUTES;
        return context.setTimeout({
            jobPath,
            jobId,
            fileId,
            fileName,
            timeoutMinutes: minutes,
            deadline: Date.now() + minutes * 60 * 1000
        }, pollDelay(responseHeaders['retry-after'] || responseHeaders['Retry-After']));
    }
};
