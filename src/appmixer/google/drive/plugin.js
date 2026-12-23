'use strict';

// Google Picker views (`google.picker.ViewId`) a `googlepicker` field may ask for in its `view`.
const VIEWS = [
    'DOCS',
    'DOCS_IMAGES',
    'DOCS_IMAGES_AND_VIDEOS',
    'DOCS_VIDEOS',
    'DOCUMENTS',
    'DRAWINGS',
    'FOLDERS',
    'FORMS',
    'PDFS',
    'PRESENTATIONS',
    'SPREADSHEETS'
];
const MAX_TITLE_LENGTH = 200;

// The window itself is the dialog: the picker fills it, without Google's overlay and centering. The class
// names are Google's and undocumented; if they change, the picker falls back to its centered dialog.
const PAGE_STYLE = 'html,body{margin:0;height:100%;overflow:hidden}' +
    '.picker-dialog-bg{display:none!important}' +
    '.picker-dialog{top:0!important;left:0!important;border:0!important;box-shadow:none!important}' +
    '.picker-dialog,.picker-dialog-content,.picker-dialog-content iframe{width:100vw!important;height:100vh!important}';

// The script of the picker page. It builds the picker the way the SDK's googlepicker field did, and reports
// the result to core with a form-encoded beacon (Chrome refuses sendBeacon with a JSON Blob).
const pageScript = values => `(function() {
    var values = ${values};
    var sent = false;
    function send(action, itemId) {
        if (sent) {
            return;
        }
        var body = new URLSearchParams({ resultSecret: values.resultSecret, action: action });
        if (itemId) {
            body.set('itemId', itemId);
        }
        sent = navigator.sendBeacon(values.resultUrl, body);
    }
    // Core keeps the first result, so 'closed' goes only when nothing was sent.
    window.addEventListener('pagehide', function() {
        send('closed');
    });
    gapi.load('picker', function() {
        var picker = google.picker;
        var builder = new picker.PickerBuilder();
        values.options.views.forEach(function(viewId) {
            if (viewId === 'FOLDERS') {
                var view = new picker.DocsView(picker.ViewId.FOLDERS);
                view.setSelectFolderEnabled(true);
                builder.addView(view);
            } else {
                builder.addView(picker.ViewId[viewId]);
            }
        });
        if (values.options.title) {
            document.title = values.options.title;
            builder.setTitle(values.options.title);
        }
        builder.setOAuthToken(values.accessToken).setCallback(function(data) {
            // The app cannot close this window, the page runs under COOP same-origin.
            if (data.action === picker.Action.PICKED) {
                send('picked', data.docs[0].id);
                window.close();
            } else if (data.action === picker.Action.CANCEL) {
                send('cancelled');
                window.close();
            }
        });
        builder.setSize(window.innerWidth, window.innerHeight);
        builder.build().setVisible(true);
    });
})();`;

/**
 * Google Drive picker served by the backend in its own window (core#5194), for the `googlepicker`
 * inspector field. Older cores have no `context.pickers`; their SDK uses the GooglePicker component.
 */
module.exports = async context => {

    if (!context.pickers) {
        return;
    }

    context.pickers.register({
        name: 'appmixer:google:drive',
        services: ['appmixer:google:drive', 'appmixer:googleDocs', 'appmixer:googleSlides'],
        scope: ['https://www.googleapis.com/auth/drive.readonly'],
        csp: { frameSrc: ['https://docs.google.com'], styleUnsafeInline: true },

        validateOptions({ views = ['DOCS'], title, ...rest } = {}) {

            const unknown = Object.keys(rest);
            if (unknown.length) {
                throw new Error(`Unknown options: ${unknown.join(', ')}.`);
            }
            if (!Array.isArray(views) || !views.length || !views.every(view => VIEWS.includes(view))) {
                throw new Error(`views must be a non-empty array of: ${VIEWS.join(', ')}.`);
            }
            if (title !== undefined && typeof title !== 'string') {
                throw new Error('title must be a string.');
            }
            return { views, title: (title || '').slice(0, MAX_TITLE_LENGTH) };
        },

        renderPage({ accessToken, options, nonce, resultUrl, resultSecret }) {

            // Escaping `<` keeps the values from closing the script element.
            const values = JSON.stringify({ accessToken, options, resultUrl, resultSecret }).replace(/</g, '\\u003c');
            return '<!doctype html><html><head><meta charset="utf-8"><title>Google Drive</title>' +
                `<style>${PAGE_STYLE}</style></head><body>` +
                `<script nonce="${nonce}" src="https://apis.google.com/js/api.js"></script>` +
                `<script nonce="${nonce}">${pageScript(values)}</script>` +
                '</body></html>';
        },

        // The stored item comes from Google, not from the page.
        async resolveItem({ auth, itemId }) {

            const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(itemId)}`);
            url.searchParams.set('fields', 'id,name,mimeType');
            url.searchParams.set('supportsAllDrives', 'true');
            const response = await fetch(url, { headers: { Authorization: `Bearer ${auth.accessToken}` } });
            if (!response.ok) {
                throw new Error(`Google Drive files.get failed with ${response.status}: ${await response.text()}`);
            }
            const { id, name, mimeType } = await response.json();
            return { id, name, mimeType };
        }
    });
};
