'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AI = require('../ai.js');
const S = require('../summarize.js');
const SAMPLE = require('../sample.js');

// Runs the real worker source, with a stand-in for the library and for the worker's surroundings.
function fakeWorker(log, pipeline) {
    return (source) => {
        const worker = {
            terminated: false,
            terminate() { this.terminated = true; log.push('terminated'); },
            postMessage(data) { log.push(data.type); inside.onmessage({ data }); }
        };
        const inside = {
            fetch: async () => 'open',
            XMLHttpRequest: class {},
            postMessage: (data) => queueMicrotask(() => worker.terminated || worker.onmessage({ data }))
        };
        const body = source.replace(/await import\(([^)]*)\)/, 'await library($1)');
        new Function('self', 'library', body)(inside, async (url) => {
            log.push(url);
            return { pipeline: (...args) => pipeline(inside, ...args) };
        });
        return worker;
    };
}

test('the library version is pinned', () => {
    assert.match(AI.LIBRARY_URL, /transformers@\d+\.\d+\.\d+\//);
});

test('loads once, reports progress, writes, and has no network while it holds the text', async () => {
    const log = [];
    const progress = [];
    const rewriter = AI.createRewriter(fakeWorker(log, async (inside, task, model, options) => {
        assert.deepEqual([task, model, options.dtype], ['summarization', AI.MODEL, 'q8']);
        assert.equal(await inside.fetch(), 'open');
        options.progress_callback({ status: 'initiate', file: 'a' });
        options.progress_callback({ status: 'progress', file: 'a', loaded: 5, total: 10 });
        options.progress_callback({ status: 'progress', file: 'b', loaded: 7, total: 9 });
        options.progress_callback({ status: 'progress', file: 'a', loaded: 10, total: 10 });
        return async (text, settings) => {
            await assert.rejects(inside.fetch('https://example.com', { method: 'POST', body: text }), /off/);
            assert.equal(inside.XMLHttpRequest, undefined);
            assert.ok(settings.max_new_tokens > settings.min_length);
            return [{ summary_text: ' Tools stay .  It works , they say .' }];
        };
    }));
    await rewriter.load((bytes) => progress.push(bytes));
    assert.deepEqual(progress, [5, 12, 17]);
    assert.ok(rewriter.isReady());
    const parts = [];
    const result = await rewriter.rewrite(SAMPLE, 25, (i, n) => parts.push([i, n]));
    assert.deepEqual(result, { text: 'Tools stay. It works, they say.', trimmed: false });
    assert.deepEqual(parts, [[1, 1]]);
    await rewriter.load();
    assert.deepEqual(log, ['load', AI.LIBRARY_URL, 'write']);
});

test('a failed load rejects, and the next try starts over', async () => {
    const log = [];
    let works = false;
    const rewriter = AI.createRewriter(fakeWorker(log, async () => {
        if (!works) throw new Error('offline');
        return async () => [{ summary_text: 'Fine.' }];
    }));
    await assert.rejects(rewriter.load(), /offline/);
    assert.equal(rewriter.isReady(), false);
    works = true;
    await rewriter.load();
    assert.equal((await rewriter.rewrite(SAMPLE, 25)).text, 'Fine.');
});

test('cancel stops the worker and rejects with AbortError', async () => {
    const log = [];
    const rewriter = AI.createRewriter(fakeWorker(log, () => new Promise(() => {})));
    const loading = rewriter.load();
    rewriter.cancel();
    await assert.rejects(loading, { name: 'AbortError' });
    assert.ok(log.includes('terminated'));
});

test('short texts go to the model whole, in order', () => {
    const { sections, trimmed } = AI.planSections(SAMPLE);
    assert.equal(trimmed, false);
    assert.equal(sections.join(' '), SAMPLE.replace(/\s+/g, ' '));
});

test('long texts are cut to what the model can read', () => {
    const long = Array.from({ length: 60 }, (_, i) => SAMPLE.replaceAll('Millbrook', `Town${i}`)).join('\n\n').slice(0, 100000);
    for (const text of [long.slice(0, 5000), long.slice(0, 9000), long, 'x'.repeat(50000)]) {
        const { sections, trimmed } = AI.planSections(text);
        assert.ok(sections.length >= 1 && sections.length <= 4);
        for (const section of sections) assert.ok(section.length > 0 && section.length <= 2800, String(section.length));
        if (text.length > 20000) assert.equal(trimmed, true);
        if (text.length === 9000) assert.equal(sections.join(' ').length, S.splitBlocks(text).join(' ').length);
    }
});

test('the length setting stays inside what the model was trained on', () => {
    for (const percent of [10, 25, 60]) {
        for (const text of ['one two three', SAMPLE, `${SAMPLE} ${SAMPLE}`]) {
            const { max_new_tokens: most, min_length: least } = AI.lengthOptions(text, percent);
            assert.ok(most >= 30 && most <= 142 && least < most);
        }
    }
});

test('the page works under a subpath and states the download', () => {
    const root = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    for (const [, file] of html.matchAll(/(?:src|stylesheet" href)="([^"]+)"/g)) assert.ok(fs.existsSync(path.join(root, file)), file);
    assert.match(html, /about <strong>290 MB<\/strong>/);
    assert.match(html, /form-action 'none'/);
});
