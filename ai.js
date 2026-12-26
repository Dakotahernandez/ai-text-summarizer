// AI rewrite mode. Runs a summarization model inside this browser, in a worker so the page stays usable.
// Nothing here is downloaded until load() is called.
(function (root) {
    'use strict';

    const Summarize = root.Summarize || require('./summarize.js');

    const LIBRARY_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
    const MODEL = 'Xenova/distilbart-cnn-6-6';
    // 8-bit weights: about 129 MB encoder and 155 MB decoder, plus the tokenizer.
    const DOWNLOAD_BYTES = 284e6;

    // The model reads at most 1,024 tokens at once. English runs at about 4 to 5 characters a token.
    const SECTION_CHARS = 2800;
    const MAX_SECTIONS = 4;

    // The worker is started from this text, because browsers refuse worker files on pages opened from disk.
    // Order matters: it fetches the model, shuts off its own network access, and only then says it is ready.
    // The page sends the visitor's text after that, never before.
    function workerSource() {
        return `
let summarizer;
self.onmessage = async ({ data }) => {
    try {
        if (data.type === 'load') {
            const { pipeline } = await import(${JSON.stringify(LIBRARY_URL)});
            summarizer = await pipeline('summarization', ${JSON.stringify(MODEL)}, {
                dtype: 'q8',
                device: 'wasm',
                progress_callback: (event) => {
                    if (event.status === 'progress') {
                        self.postMessage({ type: 'progress', file: event.file, loaded: event.loaded, total: event.total });
                    }
                }
            });
            self.fetch = () => Promise.reject(new Error('Network access is off once the model is loaded.'));
            self.XMLHttpRequest = self.WebSocket = self.EventSource = undefined;
            self.postMessage({ type: 'ready' });
        } else if (data.type === 'write') {
            const [result] = await summarizer(data.text, data.options);
            self.postMessage({ type: 'written', text: result.summary_text });
        }
    } catch (error) {
        self.postMessage({ type: 'error', message: String(error && error.message || error) });
    }
};`;
    }

    // Cuts a text into parts the model can read whole. A text too long for that is first
    // shortened with Quick mode, and "trimmed" says so.
    function planSections(text) {
        const room = SECTION_CHARS * MAX_SECTIONS * 0.85;
        const trimmed = text.length > room;
        const source = trimmed ? Summarize.summarize(text, 100 * room / text.length) : null;
        const sentences = (source ? source.sentences : Summarize.splitBlocks(text).flatMap(Summarize.splitSentences))
            // One endless "sentence", such as a pasted log, still has to fit.
            .flatMap((s) => s.match(new RegExp(`[\\s\\S]{1,${SECTION_CHARS}}`, 'g')));
        const total = sentences.reduce((sum, s) => sum + s.length + 1, 0);
        // Even parts, so the last one is not a leftover sentence.
        const target = total / Math.ceil(total / (SECTION_CHARS * 0.85));
        const sections = [''];
        for (const sentence of sentences) {
            const last = sections[sections.length - 1];
            const full = last.length + sentence.length + 1 > SECTION_CHARS;
            if (last && (full || last.length >= target)) sections.push(sentence);
            else sections[sections.length - 1] = last ? `${last} ${sentence}` : sentence;
        }
        const kept = sections.slice(0, MAX_SECTIONS);
        return { sections: kept, trimmed: trimmed || kept.length < sections.length };
    }

    // The model was trained on short news summaries, so longer than 142 tokens a part does not suit it.
    function lengthOptions(section, percent) {
        const wanted = Math.round(Summarize.countWords(section) * 1.35 * percent / 100);
        const most = Math.min(142, Math.max(30, wanted));
        return { max_new_tokens: most, min_length: Math.round(most * 0.4) };
    }

    // The model leaves spaces before punctuation.
    function tidy(text) {
        return text.replace(/\s+/g, ' ').replace(/ ([.,!?;:])(?=\s|$)/g, '$1').trim();
    }

    function createRewriter(startWorker = startBlobWorker) {
        let worker = null;
        let ready = false;
        let waiting = null; // { resolve, reject, onProgress, type }

        function stop(reason) {
            worker?.terminate();
            worker = null;
            ready = false;
            const { reject } = waiting || {};
            waiting = null;
            reject?.(reason);
        }

        function receive(message, files) {
            if (!waiting) return;
            if (message.type === 'progress') {
                files.set(message.file, message.loaded);
                waiting.onProgress?.([...files.values()].reduce((sum, n) => sum + n, 0));
            } else if (message.type === 'error') {
                stop(new Error(message.message));
            } else if (message.type === waiting.type) {
                const { resolve } = waiting;
                waiting = null;
                resolve(message.text);
            }
        }

        function ask(type, message, onProgress) {
            return new Promise((resolve, reject) => {
                waiting = { type, resolve, reject, onProgress };
                worker.postMessage(message);
            });
        }

        async function load(onProgress) {
            if (ready) return;
            const files = new Map();
            worker = startWorker(workerSource());
            worker.onmessage = ({ data }) => receive(data, files);
            worker.onerror = (event) => stop(new Error(event.message || 'The AI worker could not start.'));
            await ask('ready', { type: 'load' }, onProgress);
            ready = true;
        }

        async function rewrite(text, percent, onPart) {
            const { sections, trimmed } = planSections(text);
            const parts = [];
            for (const [i, section] of sections.entries()) {
                onPart?.(i + 1, sections.length);
                parts.push(tidy(await ask('written', { type: 'write', text: section, options: lengthOptions(section, percent) })));
            }
            return { text: parts.join('\n\n'), trimmed };
        }

        return {
            load,
            rewrite,
            isReady: () => ready,
            cancel: () => stop(new DOMException('Cancelled', 'AbortError'))
        };
    }

    function startBlobWorker(source) {
        const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        // Not a module worker: Chrome refuses those on pages opened from disk.
        const worker = new Worker(url);
        // Chrome needs the address until the worker has started.
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        return worker;
    }

    const Rewriter = { LIBRARY_URL, MODEL, DOWNLOAD_BYTES, workerSource, planSections, lengthOptions, tidy, createRewriter };

    if (typeof module === 'object' && module.exports) module.exports = Rewriter;
    else root.Rewriter = Rewriter;
})(globalThis);
