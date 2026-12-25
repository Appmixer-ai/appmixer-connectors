'use strict';
const path = require('path');
const zlib = require('zlib');
const Stream = require('stream');
const { Parse } = require('unzipper');
const tarStream = require('tar-stream');

// Protection against archive bombs. Override with the module config values (bytes / count).
const DEFAULT_MAX_TOTAL_SIZE = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 10000;

function detectFormat(inputFormat, archiveName) {

    if (inputFormat && inputFormat !== 'auto') {
        return inputFormat;
    }
    const name = (archiveName || '').toLowerCase();
    if (name.endsWith('.tar.gz') || name.endsWith('.tgz')) return 'tgz';
    if (name.endsWith('.tar')) return 'tar';
    return 'zip';
}

function shouldSkip(entryPath) {

    // macOS metadata (Finder, AppleDouble resource forks), not real content.
    const base = path.posix.basename(entryPath);
    return entryPath.startsWith('__MACOSX/') || base === '.DS_Store' || base.startsWith('._');
}

// Counts the bytes flowing through and fails once the total limit is exceeded.
function sizeGuard(state, limit) {

    return new Stream.Transform({
        transform(chunk, encoding, callback) {
            state.totalSize += chunk.length;
            if (state.totalSize > limit) {
                const err = new Error(`Archive content exceeds the limit of ${limit} bytes.`);
                err.limitExceeded = true;
                return callback(err);
            }
            callback(null, chunk);
        }
    });
}

async function* zipEntries(readStream) {

    const zip = readStream.pipe(Parse({ forceStream: true }));
    for await (const entry of zip) {
        if (entry.type === 'Directory') {
            entry.autodrain();
            continue;
        }
        yield { entryPath: entry.path, stream: entry, skip: () => entry.autodrain() };
    }
}

async function* tarEntries(readStream, gzip) {

    const extract = tarStream.extract();
    const source = gzip ? readStream.pipe(zlib.createGunzip()) : readStream;
    source.on('error', (err) => extract.destroy(err));
    source.pipe(extract);
    for await (const entry of extract) {
        if (entry.header.type !== 'file') {
            entry.resume();
            continue;
        }
        yield { entryPath: entry.header.name, stream: entry, skip: () => entry.resume() };
    }
}

async function extractAll(context, entries, { maxTotalSize, maxEntries }) {

    const state = { totalSize: 0 };
    const files = [];

    for await (const { entryPath, stream, skip } of entries) {
        if (shouldSkip(entryPath)) {
            skip();
            continue;
        }
        if (files.length >= maxEntries) {
            throw new context.CancelError(`Archive contains more than ${maxEntries} files.`);
        }
        // Only the base name is used for the stored file; the original path is kept in the output.
        const fileName = path.posix.basename(entryPath);
        const guarded = stream.pipe(sizeGuard(state, maxTotalSize));
        stream.on('error', (err) => guarded.destroy(err));
        const saved = await context.saveFileStream(fileName, guarded);
        files.push({
            fileId: saved.metadata?.fileId || saved.fileId,
            fileName,
            path: entryPath,
            size: saved.metadata?.length ?? saved.length
        });
    }
    return files;
}

module.exports = {

    async receive(context) {

        const { fileId, inputFormat = 'auto', outputType = 'object' } = context.messages.in.content;

        if (!fileId) {
            throw new context.CancelError('File ID is required!');
        }

        const limits = {
            maxTotalSize: Number(context.config?.UNARCHIVE_MAX_TOTAL_SIZE) || DEFAULT_MAX_TOTAL_SIZE,
            maxEntries: Number(context.config?.UNARCHIVE_MAX_ENTRIES) || DEFAULT_MAX_ENTRIES
        };

        const fileInfo = await context.getFileInfo(fileId);
        const format = detectFormat(inputFormat, fileInfo?.filename);
        if (!['zip', 'tar', 'tgz'].includes(format)) {
            throw new context.CancelError(`Unsupported archive format: ${format}`);
        }

        const readStream = await context.getFileReadStream(fileId);
        const entries = format === 'zip' ? zipEntries(readStream) : tarEntries(readStream, format === 'tgz');

        let files;
        try {
            files = await extractAll(context, entries, limits);
        } catch (err) {
            if (err instanceof context.CancelError) throw err;
            // Limits and broken or mis-detected archives will not succeed on a retry.
            if (err.limitExceeded) throw new context.CancelError(err.message);
            if (/signature|invalid|unexpected end|header/i.test(err.message)) {
                throw new context.CancelError(`Could not read the file as ${format.toUpperCase()} archive: ${err.message}`);
            }
            throw err;
        }

        if (outputType === 'array') {
            return context.sendJson({ files, count: files.length }, 'out');
        }
        for (const file of files) {
            await context.sendJson(file, 'out');
        }
    }
};
