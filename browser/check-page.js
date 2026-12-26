// Drives the real page in Chrome. The AI model itself is not downloaded:
// one check uses a stand-in library, one uses the real library with broken model files.
// Needs an installed Chrome and two packages:
//   npm install --no-save playwright-core@1.63.0
//   npm pack @huggingface/transformers@3.8.1 && tar xzf huggingface-transformers-3.8.1.tgz -C /some/folder
//   node browser/check-page.js /some/folder/package/dist [folder for screenshots]
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');
const SAMPLE = require('../sample.js');
const WORDS = require('../summarize.js').countWords(SAMPLE);
const { LIBRARY_URL, MODEL } = require('../ai.js');

const root = path.join(__dirname, '..');
const [library, shots] = process.argv.slice(2);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// Like GitHub Pages: the site sits in a folder named after the repo.
const server = http.createServer((request, response) => {
    const name = new URL(request.url, 'http://x').pathname.replace(/^\/ai-text-summarizer\//, '') || 'index.html';
    const file = path.join(root, name);
    if (!request.url.startsWith('/ai-text-summarizer/') || !file.startsWith(root) || !fs.existsSync(file)) {
        response.writeHead(404).end();
        return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' }).end(fs.readFileSync(file));
});

// Downloads one pretend model file, then "summarizes" by reporting what it was given.
const FAKE_LIBRARY = `
export async function pipeline(task, model, options) {
    const file = await fetch('https://huggingface.co/' + model + '/resolve/main/onnx/fake.onnx');
    const bytes = await file.arrayBuffer();
    options.progress_callback({ status: 'progress', file: 'fake.onnx', loaded: 142e6, total: 284e6 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    return async (text) => {
        let leaked = 'blocked';
        try { await fetch('https://huggingface.co/leak', { method: 'POST', body: text }); leaked = 'LEAKED'; } catch {}
        return [{ summary_text: ' <b>Rewritten</b> from ' + text.length + ' characters, network ' + leaked + ' .' }];
    };
}`;

async function main() {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${server.address().port}/ai-text-summarizer/`;
    const disk = pathToFileURL(path.join(root, 'index.html')).href;
    const browser = await chromium.launch({ channel: 'chrome' });
    let failed = 0;

    async function check(name, options, steps) {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1000, height: 900 }, colorScheme: 'light', ...options });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        const problems = [];
        const logs = [];
        const outside = []; // every request that leaves the page's own folder
        page.on('pageerror', (error) => problems.push(error.message));
        page.on('console', (message) => logs.push(message.text()));
        await context.route(/^https:/, async (route) => {
            const request = route.request();
            outside.push({ method: request.method(), url: request.url(), body: request.postData() });
            const headers = { 'Access-Control-Allow-Origin': '*' };
            if (request.url() === LIBRARY_URL) {
                return route.fulfill({ contentType: 'text/javascript', headers, body: FAKE_LIBRARY });
            }
            return route.fulfill({ contentType: 'application/octet-stream', headers, body: 'x'.repeat(100) });
        });
        try {
            await steps(page, outside, logs, context);
            assert.deepEqual(problems, [], 'script errors');
            console.log(`ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`FAIL ${name}\n${error.stack}\nconsole: ${logs.join(' | ').slice(0, 1500)}`);
        }
        await context.close();
    }

    const shot = async (page, name) => {
        if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true });
    };
    const text = (page, selector) => page.locator(selector).innerText();
    const noTextSent = (outside) => {
        for (const { method, url, body } of outside) {
            assert.equal(method, 'GET', url);
            assert.equal(body, null, url);
            assert.ok(!/Millbrook|library%20will|tools/i.test(url), url);
        }
    };

    for (const [name, url] of [['Pages subpath', address], ['opened from disk', disk]]) {
        await check(`${name}: quick mode, length, theme`, {}, async (page, outside) => {
            await page.goto(url);
            assert.ok(await page.isDisabled('#summarize-btn'));
            await page.click('#sample-btn');
            assert.equal(await text(page, '#char-counter'), `${WORDS} words, ${SAMPLE.length.toLocaleString('en-US')} / 200,000 characters`);
            await page.click('#summarize-btn');
            assert.match(await text(page, '#written-by'), /Quick mode/);
            assert.match(await text(page, '#output'), /will keep lending tools/);
            assert.match(await text(page, '#word-count'), new RegExp(`^${WORDS} words before, \\d+ after \\(2\\d%\\)$`));
            await shot(page, name === 'Pages subpath' ? 'quick-light' : 'quick-disk');
            const short = (await text(page, '#output')).length;
            await page.fill('#length', '60');
            await page.dispatchEvent('#length', 'change');
            assert.ok((await text(page, '#output')).length > short * 1.5);
            await page.click('.toggle-switch');
            assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
            await page.reload();
            assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
            assert.equal(outside.length, 0, 'quick mode asks for nothing');
        });

        await check(`${name}: AI mode with a stand-in library`, { colorScheme: 'dark' }, async (page, outside) => {
            await page.goto(url);
            await page.click('#sample-btn');
            await page.check('input[value="ai"]');
            assert.match(await text(page, '#ai-note'), /290 MB/);
            await page.waitForTimeout(200);
            assert.equal(outside.length, 0, 'choosing the mode downloads nothing yet');
            await page.click('#summarize-btn');
            await page.waitForFunction(() => /142 of about 284 MB/.test(document.querySelector('#status').textContent));
            if (name === 'Pages subpath') await shot(page, 'ai-progress');
            await page.waitForSelector('#result:not([hidden])');
            assert.match(await text(page, '#output'), /^<b>Rewritten<\/b> from 1\d\d\d characters, network blocked\.$/);
            assert.equal(await page.locator('#output b').count(), 0);
            assert.match(await text(page, '#written-by'), /AI rewrite mode[\s\S]*can get facts wrong/);
            assert.equal(await text(page, '#summarize-btn'), 'Rewrite with AI');
            if (name === 'Pages subpath') await shot(page, 'ai-dark');
            assert.deepEqual(outside.map((r) => r.url), [LIBRARY_URL, `https://huggingface.co/${MODEL}/resolve/main/onnx/fake.onnx`]);
            noTextSent(outside);
        });

        // Goes as far as possible without the 284 MB model: the real library starts in the worker, asks
        // for the right files, starts its WebAssembly engine, and the engine refuses the broken model.
        if (library) await check(`${name}: AI mode with the real library`, {}, async (page, outside, logs, context) => {
            const files = {
                'config.json': { model_type: 'bart', architectures: ['BartForConditionalGeneration'], is_encoder_decoder: true, d_model: 8, encoder_attention_heads: 1, decoder_attention_heads: 1, encoder_layers: 1, decoder_layers: 1 },
                'generation_config.json': {},
                'tokenizer_config.json': { tokenizer_class: 'BartTokenizer' },
                'tokenizer.json': { version: '1.0', added_tokens: [], normalizer: null, pre_tokenizer: null, post_processor: null, decoder: null, model: { type: 'BPE', vocab: { a: 0 }, merges: [] } }
            };
            await context.route(/^https:/, (route) => {
                const url = route.request().url();
                outside.push({ method: route.request().method(), url, body: route.request().postData() });
                const headers = { 'Access-Control-Allow-Origin': '*' };
                const base = LIBRARY_URL.slice(0, LIBRARY_URL.lastIndexOf('/') + 1);
                if (url.startsWith(base)) {
                    const name = url.slice(base.length);
                    return route.fulfill({ headers, contentType: name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript', body: fs.readFileSync(path.join(library, path.basename(name))) });
                }
                const json = files[path.basename(url)];
                return route.fulfill({ headers, contentType: 'application/octet-stream', body: json ? JSON.stringify(json) : 'not a model' });
            });
            await page.goto(url);
            await page.click('#sample-btn');
            await page.check('input[value="ai"]');
            await page.click('#summarize-btn');
            await page.waitForSelector('#error:not([hidden])', { timeout: 40000 });
            const asked = outside.map((r) => r.url.split('/').pop());
            for (const file of ['transformers.min.js', 'config.json', 'tokenizer.json', 'encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx']) {
                assert.ok(asked.includes(file), `asks for ${file}, got ${asked}`);
            }
            assert.ok(asked.some((file) => file.endsWith('.wasm')), `starts the engine, got ${asked}`);
            assert.match(logs.join('\n'), /protobuf|create a session/i);
            assert.match(await text(page, '#error'), /could not be loaded[\s\S]*Quick mode still works/);
            noTextSent(outside);
        });
    }

    await check('AI mode: cancel, then offline', {}, async (page, outside, logs, context) => {
        await page.goto(address);
        await page.click('#sample-btn');
        await page.check('input[value="ai"]');
        await context.route(/^https:/, () => {}); // never answers
        await page.click('#summarize-btn');
        await page.click('#cancel-btn');
        await page.waitForFunction(() => document.querySelector('#status').textContent === 'Cancelled.');
        assert.ok(await page.isEnabled('#summarize-btn'));
        await context.route(/^https:/, (route) => route.abort());
        await page.click('#summarize-btn');
        await page.waitForSelector('#error:not([hidden])');
        assert.match(await text(page, '#error'), /could not be loaded/);
        assert.ok(await page.isEnabled('#summarize-btn'));
    });

    await check('the browser blocks connections to anywhere else', {}, async (page) => {
        await page.goto(address);
        const sent = await page.evaluate(() => fetch('https://example.com/', { method: 'POST', body: 'x' }).then(() => true, () => false));
        assert.equal(sent, false);
    });

    await check('files, copy, download, limits', { permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true }, async (page, outside) => {
        await page.goto(address);
        const give = (name, content) => page.setInputFiles('#file-input', { name, mimeType: 'text/plain', buffer: Buffer.from(content) });
        await give('notes.md', '# Title\n\nSome **bold** words with <img src=x onerror=alert(1)> in them.');
        await page.waitForFunction(() => /Opened notes\.md/.test(document.querySelector('#status').textContent));
        assert.equal(await page.inputValue('#input-text'), 'Title\n\nSome bold words with <img src=x onerror=alert(1)> in them.');
        await page.click('#summarize-btn');
        assert.equal(await page.locator('#output img').count(), 0);
        assert.equal(await text(page, '#output'), 'Some bold words with <img src=x onerror=alert(1)> in them.');
        await page.click('#copy-btn');
        await page.waitForFunction(() => document.querySelector('#status').textContent === 'Copied.');
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Some bold words with <img src=x onerror=alert(1)> in them.');
        const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-btn')]);
        assert.equal(download.suggestedFilename(), 'summary.txt');
        assert.match(fs.readFileSync(await download.path(), 'utf8'), /^Some bold words.*\n$/);

        await give('photo.png', 'x');
        assert.match(await text(page, '#error'), /\.txt or \.md/);
        await give('odd.txt', 'PK\u0000\u0001');
        await page.waitForFunction(() => /does not look like a text file/.test(document.querySelector('#error').textContent));

        await page.fill('#input-text', 'a '.repeat(100001));
        assert.ok(await page.isDisabled('#summarize-btn'));
        assert.match(await text(page, '#char-counter'), /Too long/);
        await page.fill('#input-text', '?!');
        await page.click('#summarize-btn');
        assert.match(await text(page, '#error'), /no words/);
        await page.fill('#input-text', 'Too short.');
        await page.check('input[value="ai"]');
        await page.click('#summarize-btn');
        assert.match(await text(page, '#error'), /at least 40 words/);
        assert.equal(outside.length, 0);
    });

    await check('phone', { viewport: { width: 320, height: 700 }, hasTouch: true }, async (page) => {
        await page.goto(address);
        await page.click('#sample-btn');
        await page.check('input[value="ai"]');
        await shot(page, 'phone-ai');
        await page.check('input[value="quick"]');
        await page.click('#summarize-btn');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page scrolls sideways');
        await shot(page, 'phone-quick');
    });

    await check('works from the keyboard', {}, async (page) => {
        await page.goto(address);
        await page.keyboard.press('Tab');
        await page.keyboard.press('Space');
        assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
        await page.keyboard.press('Tab');
        await page.keyboard.type(SAMPLE.slice(0, 260));
        await page.focus('input[value="quick"]');
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.isVisible('#ai-note'));
        await page.keyboard.press('ArrowUp');
        await page.focus('#summarize-btn');
        await page.keyboard.press('Enter');
        assert.ok(await page.isVisible('#result'));
    });

    await browser.close();
    server.close();
    process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
