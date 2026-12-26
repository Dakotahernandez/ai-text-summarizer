'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../summarize.js');
const SAMPLE = require('../sample.js');

test('sentences: titles, initials, decimals, abbreviations, addresses', () => {
    assert.deepEqual(S.splitSentences('Dr. J. R. Smith paid $3.50 at 5 p.m. The shop, e.g. Acme Inc., closed. ' +
        'It is in the U.S. The U.S. Navy left. See No. 5 and Fig. 2. Visit example.com. Use v1.2 now?! Yes.'), [
        'Dr. J. R. Smith paid $3.50 at 5 p.m.',
        'The shop, e.g. Acme Inc., closed.',
        'It is in the U.S.',
        'The U.S. Navy left.',
        'See No. 5 and Fig. 2.',
        'Visit example.com.',
        'Use v1.2 now?!',
        'Yes.'
    ]);
});

test('sentences: quotes, ellipses, dates, years and other scripts', () => {
    assert.deepEqual(S.splitSentences('"Why?" she asked. "Stop." He left... then came back. We met on Jan. 5. It rained in 2024. Then it stopped.'), [
        '"Why?" she asked.', '"Stop."', 'He left... then came back.', 'We met on Jan. 5.', 'It rained in 2024.', 'Then it stopped.'
    ]);
    assert.deepEqual(S.splitSentences('今天很好。明天呢？'), ['今天很好。', '明天呢？']);
    assert.deepEqual(S.splitSentences('no closing mark'), ['no closing mark']);
    assert.deepEqual(S.splitSentences(' ... !!! '), []);
});

test('blocks: wrapped lines join, blank lines and bullets split', () => {
    assert.deepEqual(S.splitBlocks('One line\r\nwrapped here.\r\n\r\n- first\n- second\n  more\n3. third\n\n\nEnd'),
        ['One line wrapped here.', 'first', 'second more', 'third', 'End']);
});

test('summary sentences are copied unchanged and stay in order', () => {
    for (const percent of [10, 25, 40, 60]) {
        const { sentences, text } = S.summarize(SAMPLE, percent);
        let from = 0;
        for (const sentence of sentences) {
            const at = SAMPLE.indexOf(sentence, from);
            assert.ok(at >= 0, `out of order or changed: ${sentence}`);
            from = at + sentence.length;
        }
        assert.equal(text, sentences.join(' '));
    }
});

test('length follows the setting and never overshoots by more than one sentence allowance', () => {
    const total = S.countWords(SAMPLE);
    let last = 0;
    for (const percent of [10, 20, 30, 40, 50, 60]) {
        const words = S.countWords(S.summarize(SAMPLE, percent).text);
        assert.ok(words <= total * percent / 100 * 1.1 + 1, `${percent}% gave ${words} of ${total}`);
        assert.ok(words >= last, `${percent}% is shorter than the step before`);
        last = words;
    }
});

test('the sample keeps its main point', () => {
    assert.match(S.summarize(SAMPLE, 10).text, /will keep lending tools/);
    assert.match(S.summarize(SAMPLE, 25).text, /voted 6 to 1/);
});

test('repeated sentences are used once', () => {
    const line = 'The bridge over the river will close for repairs in March.';
    const text = `${line} ${line} ${line} Drivers will need to use the tunnel. Buses will run every ten minutes.`;
    assert.equal(S.summarize(text, 60).sentences.filter((s) => s === line).length, 1);
});

test('headings are not used as sentences', () => {
    const text = 'Bridge repairs\n\nThe bridge will close for repairs in March. Bridge repairs will take six weeks.\n\nDetours\n\nDrivers can use the tunnel.';
    const { sentences } = S.summarize(text, 60);
    assert.ok(!sentences.includes('Bridge repairs') && !sentences.includes('Detours'));
});

test('odd input: empty, marks only, one sentence, no stops, only common words', () => {
    assert.equal(S.summarize('', 25).text, '');
    assert.equal(S.summarize(' \n ?! ... \n', 25).text, '');
    assert.equal(S.summarize('Just one sentence here.', 10).text, 'Just one sentence here.');
    assert.equal(S.summarize('a list of words with no stop at the end', 10).text, 'a list of words with no stop at the end');
    assert.ok(S.summarize('It is. He was. They were. We are. You can.', 40).text);
});

test('200,000 characters take well under five seconds', () => {
    const words = SAMPLE.replace(/[.,"]/g, '').split(/\s+/);
    let seed = 1;
    const pick = () => words[(seed = seed * 16807 % 2147483647) % words.length];
    let text = '';
    while (text.length < 200000) text += Array.from({ length: 15 }, pick).join(' ') + '. ';
    const started = performance.now();
    S.summarize(text.slice(0, 200000), 25);
    // One long word run must not blow up either.
    S.summarize('x'.repeat(200000), 25);
    S.summarize('. '.repeat(100000), 25);
    S.summarize('a. '.repeat(66000), 25);
    assert.ok(performance.now() - started < 5000);
});

test('markdown marks go, words stay', () => {
    const cleaned = S.cleanMarkdown('---\ntitle: x\n---\n# Title #\nSome **bold**, *soft* and `code` with a [link](http://x.y) and snake_case_name.\n\n```js\nlet a = 1;\n```\n\n> quoted\n\n| a | b |\n|---|---|\n\n![pic](a.png)\n* item 2 * 3\n---\nEnd');
    assert.equal(cleaned, 'Title\n\nSome bold, soft and code with a link and snake_case_name.\n\nquoted\n\n* item 2 * 3\n\nEnd');
});

test('an unclosed code fence does not eat anything before it', () => {
    assert.equal(S.cleanMarkdown('Before.\n\n```\ncode'), 'Before.');
});

test('word counts', () => {
    assert.equal(S.countWords("It's 3.5 well-known words, isn't it?"), 6);
    assert.equal(S.countWords(''), 0);
    assert.ok(S.countWords('今天天气很好') >= 2);
});

test('files: UTF-8, UTF-16, old Windows text, and not text', () => {
    assert.equal(S.decodeText(new TextEncoder().encode('\ufeffcafé')), 'café');
    assert.equal(S.decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0])), 'hi');
    assert.equal(S.decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café');
    assert.throws(() => S.decodeText(new Uint8Array([0x50, 0x4b, 0, 1])), /text file/);
});
