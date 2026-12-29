'use strict';

const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '../../src/appmixer/spotify');
const lib = require(path.join(root, 'lib.js'));
const NewPlaylistItem = require(path.join(root, 'core/NewPlaylistItem/NewPlaylistItem.js'));
const NewSavedTrack = require(path.join(root, 'core/NewSavedTrack/NewSavedTrack.js'));
const RemovePlaylistItems = require(path.join(root, 'core/RemovePlaylistItems/RemovePlaylistItems.js'));
const SaveToLibrary = require(path.join(root, 'core/SaveToLibrary/SaveToLibrary.js'));
const UpdatePlaylist = require(path.join(root, 'core/UpdatePlaylist/UpdatePlaylist.js'));
const GetPlaylist = require(path.join(root, 'core/GetPlaylist/GetPlaylist.js'));

const PLAYLIST_ID = '3cEYpjA9oz9GiPac4AsH4n';
const trackId = (n) => `${'A'.repeat(21)}${n}`;

class CancelError extends Error {}

/**
 * A context that records requests and answers them from `respond(options)`. The shapes
 * are the ones the Spotify reference documents - no live account is available here.
 */
const createContext = ({ content = {}, properties = {}, state = {}, respond = () => ({}) } = {}) => {

    const context = {
        auth: { accessToken: 'token' },
        config: {},
        content,
        messages: { in: { content } },
        properties,
        state,
        requests: [],
        sent: [],
        saved: null,
        CancelError,
        httpRequest: async (options) => {
            context.requests.push(options);
            return { status: 200, headers: {}, data: respond(options) };
        },
        sendJson: async (data, port) => {
            context.sent.push({ data, port });
        },
        saveState: async (value) => {
            context.saved = value;
        },
        log: async () => {}
    };

    return context;
};

const entry = (addedAt, n) => ({
    added_at: addedAt,
    added_by: { id: 'radio1listener' },
    is_local: false,
    item: { id: trackId(n), uri: `spotify:track:${trackId(n)}`, name: `Track ${n}`, artists: [] }
});

describe('Spotify selectNewEntries', function() {

    it('records a baseline on the first call and emits nothing', function() {

        const result = lib.selectNewEntries([entry('2026-12-20T10:00:00Z', 1)], {});
        assert.deepStrictEqual(result.fresh, []);
        assert.strictEqual(result.initialized, true);
        assert.strictEqual(result.highWater, '2026-12-20T10:00:00.000Z');
    });

    it('emits entries newer than the mark, oldest first, wherever they sit in the list', function() {

        const state = { initialized: true, highWater: '2026-12-20T10:00:00.000Z', atHighWater: [] };
        const entries = [
            entry('2026-12-20T12:00:00Z', 3),
            entry('2026-12-20T09:00:00Z', 1),
            entry('2026-12-20T11:00:00Z', 2)
        ];

        const result = lib.selectNewEntries(entries, state);
        assert.deepStrictEqual(result.fresh.map((e) => e.item.name), ['Track 2', 'Track 3']);
        assert.strictEqual(result.highWater, '2026-12-20T12:00:00.000Z');
    });

    it('tells apart entries added in the same second as the mark', function() {

        const first = lib.selectNewEntries([entry('2026-12-20T10:00:00Z', 1)], {});
        const second = lib.selectNewEntries(
            [entry('2026-12-20T10:00:00Z', 1), entry('2026-12-20T10:00:00Z', 2)],
            first
        );
        assert.deepStrictEqual(second.fresh.map((e) => e.item.name), ['Track 2']);
        assert.strictEqual(second.atHighWater.length, 2);
    });

    it('keeps the mark on an empty answer, so the next answer re-emits nothing old', function() {

        const state = lib.selectNewEntries([entry('2026-12-20T10:00:00Z', 1)], {});
        const empty = lib.selectNewEntries([], state);
        assert.deepStrictEqual(empty.fresh, []);
        assert.strictEqual(empty.highWater, state.highWater);

        const again = lib.selectNewEntries([entry('2026-12-20T10:00:00Z', 1)], empty);
        assert.deepStrictEqual(again.fresh, []);
    });

    it('emits every entry once the list was empty at baseline', function() {

        const state = lib.selectNewEntries([], {});
        const result = lib.selectNewEntries([entry('2026-12-20T10:00:00Z', 1)], state);
        assert.strictEqual(result.fresh.length, 1);
    });

    it('ignores entries without added_at', function() {

        const state = { initialized: true, highWater: null, atHighWater: [] };
        const result = lib.selectNewEntries([entry(null, 1)], state);
        assert.deepStrictEqual(result.fresh, []);
    });
});

describe('Spotify parseLibraryUris', function() {

    const context = { CancelError };

    it('accepts library types, links and bare track ids', function() {

        assert.deepStrictEqual(
            lib.parseLibraryUris(context, `spotify:album:4aawyAB9vmqN3uQ7FjRGTy, ${trackId(1)}\nhttps://open.spotify.com/playlist/${PLAYLIST_ID}?si=x`),
            ['spotify:album:4aawyAB9vmqN3uQ7FjRGTy', `spotify:track:${trackId(1)}`, `spotify:playlist:${PLAYLIST_ID}`]
        );
    });

    it('takes FindTracks records', function() {

        assert.deepStrictEqual(
            lib.parseLibraryUris(context, [{ uri: `spotify:track:${trackId(1)}`, name: 'x' }]),
            [`spotify:track:${trackId(1)}`]
        );
    });

    it('rejects artists, which need another scope', function() {

        assert.throws(() => lib.parseLibraryUris(context, 'spotify:artist:0OdUWJ0sBjDrqHygGUXeCF'), CancelError);
    });
});

describe('Spotify NewPlaylistItem', function() {

    it('stops after the snapshot check when the playlist did not change', async function() {

        const context = createContext({
            properties: { playlistId: `spotify:playlist:${PLAYLIST_ID}` },
            state: { initialized: true, snapshotId: 'snap-1', highWater: '2026-12-20T10:00:00.000Z', atHighWater: [] },
            respond: () => ({ snapshot_id: 'snap-1' })
        });

        await NewPlaylistItem.tick(context);
        assert.strictEqual(context.requests.length, 1);
        assert.strictEqual(context.requests[0].url, `https://api.spotify.com/v1/playlists/${PLAYLIST_ID}`);
        assert.deepStrictEqual(context.requests[0].params, { fields: 'snapshot_id' });
        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.saved, null);
    });

    it('reads every page on a new snapshot and emits only the added entries', async function() {

        const context = createContext({
            properties: { playlistId: PLAYLIST_ID },
            state: { initialized: true, snapshotId: 'snap-1', highWater: '2026-12-20T10:00:00.000Z', atHighWater: [] },
            respond: (options) => {
                if (options.params && options.params.fields === 'snapshot_id') {
                    return { snapshot_id: 'snap-2' };
                }
                if (options.url === 'https://api.spotify.com/v1/next-page') {
                    return { items: [entry('2026-12-20T11:00:00Z', 2)], next: null };
                }
                return { items: [entry('2026-12-20T09:00:00Z', 1)], next: 'https://api.spotify.com/v1/next-page' };
            }
        });

        await NewPlaylistItem.tick(context);
        assert.deepStrictEqual(context.sent.map((s) => [s.port, s.data.name, s.data.addedAt]), [
            ['out', 'Track 2', '2026-12-20T11:00:00Z']
        ]);
        assert.strictEqual(context.saved.snapshotId, 'snap-2');
        assert.strictEqual(context.saved.highWater, '2026-12-20T11:00:00.000Z');
    });

    it('test() emits the newest entry without saving state', async function() {

        const context = createContext({
            properties: { playlistId: PLAYLIST_ID },
            respond: () => ({ items: [entry('2026-12-20T11:00:00Z', 2), entry('2026-12-20T09:00:00Z', 1)], next: null })
        });

        await NewPlaylistItem.test(context);
        assert.strictEqual(context.sent.length, 1);
        assert.strictEqual(context.sent[0].data.name, 'Track 2');
        assert.strictEqual(context.saved, null);
    });
});

describe('Spotify NewSavedTrack', function() {

    const saved = (addedAt, n) => ({ added_at: addedAt, track: entry(addedAt, n).item });

    it('walks back pages until it reaches the previous mark', async function() {

        const context = createContext({
            state: { initialized: true, highWater: '2026-12-20T10:00:00.000Z', atHighWater: [] },
            respond: (options) => {
                if (options.url === 'https://api.spotify.com/v1/me/tracks?offset=50&limit=50') {
                    return { items: [saved('2026-12-20T11:00:00Z', 2), saved('2026-12-20T09:00:00Z', 1)], next: 'more' };
                }
                return { items: [saved('2026-12-20T12:00:00Z', 3)], next: 'https://api.spotify.com/v1/me/tracks?offset=50&limit=50' };
            }
        });

        await NewSavedTrack.tick(context);
        assert.strictEqual(context.requests.length, 2);
        assert.deepStrictEqual(context.requests[0].params, { limit: 50, offset: 0 });
        assert.deepStrictEqual(context.sent.map((s) => s.data.name), ['Track 2', 'Track 3']);
        assert.strictEqual(context.sent[0].data.addedAt, '2026-12-20T11:00:00Z');
        assert.strictEqual(context.saved.highWater, '2026-12-20T12:00:00.000Z');
    });

    it('records a baseline on the first tick from one page', async function() {

        const context = createContext({
            respond: () => ({ items: [saved('2026-12-20T12:00:00Z', 3)], next: 'https://api.spotify.com/v1/me/tracks?offset=50' })
        });

        await NewSavedTrack.tick(context);
        assert.strictEqual(context.requests.length, 1);
        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.saved.initialized, true);
    });
});

describe('Spotify RemovePlaylistItems', function() {

    it('sends items objects and the snapshot to DELETE /playlists/{id}/items', async function() {

        const context = createContext({
            content: { playlistId: PLAYLIST_ID, uris: [`spotify:track:${trackId(1)}`, trackId(1), trackId(2)], snapshotId: 'snap-1' },
            respond: () => ({ snapshot_id: 'snap-2' })
        });

        await RemovePlaylistItems.receive(context);
        assert.strictEqual(context.requests[0].method, 'DELETE');
        assert.strictEqual(context.requests[0].url, `https://api.spotify.com/v1/playlists/${PLAYLIST_ID}/items`);
        assert.deepStrictEqual(context.requests[0].data, {
            items: [{ uri: `spotify:track:${trackId(1)}` }, { uri: `spotify:track:${trackId(2)}` }],
            snapshot_id: 'snap-1'
        });
        assert.deepStrictEqual(context.sent[0].data, { snapshotId: 'snap-2', removed: 2 });
    });

    it('rejects an empty list instead of sending a request', async function() {

        const context = createContext({ content: { playlistId: PLAYLIST_ID, uris: '' } });
        await assert.rejects(() => RemovePlaylistItems.receive(context), CancelError);
        assert.strictEqual(context.requests.length, 0);
    });
});

describe('Spotify SaveToLibrary', function() {

    it('sends the URIs as a query parameter in chunks of 40', async function() {

        // 41 entries but only 10 distinct ids - duplicates are dropped first.
        const uris = Array.from({ length: 41 }, (value, index) => `spotify:track:${trackId(index % 10)}`);
        const distinct = Array.from({ length: 45 }, (value, index) => `spotify:album:${String(index).padStart(22, 'C')}`);

        const context = createContext({ content: { uris: distinct.join(',') } });
        await SaveToLibrary.receive(context);
        assert.strictEqual(context.requests.length, 2);
        assert.strictEqual(context.requests[0].method, 'PUT');
        assert.strictEqual(context.requests[0].url, 'https://api.spotify.com/v1/me/library');
        assert.strictEqual(context.requests[0].params.uris.split(',').length, 40);
        assert.strictEqual(context.requests[1].params.uris.split(',').length, 5);
        assert.strictEqual(context.sent[0].data.saved, 45);

        const dedupe = createContext({ content: { uris } });
        await SaveToLibrary.receive(dedupe);
        assert.strictEqual(dedupe.sent[0].data.saved, 10);
    });
});

describe('Spotify UpdatePlaylist', function() {

    it('sends only the fields that were set', async function() {

        const context = createContext({ content: { playlistId: PLAYLIST_ID, name: 'Show 2026-12-21', public: 'false' } });
        await UpdatePlaylist.receive(context);
        assert.strictEqual(context.requests[0].method, 'PUT');
        assert.deepStrictEqual(context.requests[0].data, { name: 'Show 2026-12-21', public: false });
    });

    it('makes a collaborative playlist private and refuses collaborative + public', async function() {

        const context = createContext({ content: { playlistId: PLAYLIST_ID, collaborative: true } });
        await UpdatePlaylist.receive(context);
        assert.deepStrictEqual(context.requests[0].data, { collaborative: true, public: false });

        const conflict = createContext({ content: { playlistId: PLAYLIST_ID, collaborative: true, public: true } });
        await assert.rejects(() => UpdatePlaylist.receive(conflict), CancelError);
    });

    it('refuses a call with nothing to change', async function() {

        const context = createContext({ content: { playlistId: PLAYLIST_ID } });
        await assert.rejects(() => UpdatePlaylist.receive(context), CancelError);
    });
});

describe('Spotify GetPlaylist', function() {

    it('maps the playlist with the item count from items.total', async function() {

        const context = createContext({
            content: { playlistId: `https://open.spotify.com/playlist/${PLAYLIST_ID}` },
            respond: () => ({
                id: PLAYLIST_ID,
                uri: `spotify:playlist:${PLAYLIST_ID}`,
                name: 'Radio 1',
                snapshot_id: 'snap-1',
                owner: { id: 'radio1listener', display_name: 'Radio 1 Listener' },
                items: { total: 38 },
                images: []
            })
        });

        await GetPlaylist.receive(context);
        assert.ok(context.requests[0].params.fields.includes('items(total)'));
        assert.strictEqual(context.sent[0].data.totalItems, 38);
        assert.strictEqual(context.sent[0].data.snapshotId, 'snap-1');
        assert.strictEqual(context.sent[0].data.ownerName, 'Radio 1 Listener');
    });
});
