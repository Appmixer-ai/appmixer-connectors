const assert = require('assert');
const testUtils = require('../../../../../../test/utils.js');

// parseMD turns the Markdown task description into the HTML that RequestApprovalEmail
// puts into the approval email. It is the only user of dompurify in utils/tasks.
describe('utils/tasks lib.parseMD', () => {

    const libPath = require.resolve('../../lib.js');
    let parseMD;
    let context;

    before(() => {
        // routes.test.js replaces lib.js in the require cache with a stub; load the real module.
        delete require.cache[libPath];
        ({ parseMD } = require(libPath));
    });

    after(() => {
        delete require.cache[libPath];
    });

    beforeEach(() => {
        context = testUtils.createMockContext();
    });

    it('renders Markdown to HTML', () => {
        const html = parseMD(context, '# Title\n\n**bold** and [link](https://example.com)\n\n- one\n- two');

        assert.match(html, /<h1[^>]*>Title<\/h1>/);
        assert.ok(html.includes('<strong>bold</strong>'), html);
        assert.ok(html.includes('<a href="https://example.com">link</a>'), html);
        assert.match(html, /<ul>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/);
    });

    it('returns an empty string for an empty or missing description', () => {
        assert.strictEqual(parseMD(context, ''), '');
        assert.strictEqual(parseMD(context), '');
    });

    it('removes script elements', () => {
        const html = parseMD(context, 'before\n\n<script>alert(1)</script>\n\nafter');

        assert.doesNotMatch(html, /<script/i);
        assert.doesNotMatch(html, /alert\(1\)/);
        assert.ok(html.includes('before') && html.includes('after'), html);
    });

    it('removes event handler attributes', () => {
        const html = parseMD(context, '<img src="x" onerror="alert(1)"> <a href="#" onclick="alert(2)">x</a>');

        assert.doesNotMatch(html, /onerror|onclick/i);
    });

    it('removes javascript: URLs from Markdown and HTML links', () => {
        const html = parseMD(context, '[md](javascript:alert(1))\n\n<a href="javascript:alert(2)">html</a>');

        assert.doesNotMatch(html, /javascript:/i);
        assert.ok(html.includes('md') && html.includes('html'), html);
    });

    it('removes iframes and inline SVG scripts', () => {
        const html = parseMD(context, '<iframe src="https://evil.example"></iframe><svg><script>alert(1)</script></svg>');

        assert.doesNotMatch(html, /<iframe|<script/i);
    });
});
