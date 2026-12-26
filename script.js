(function () {
    'use strict';

    const { countWords, cleanMarkdown, decodeText, summarize } = window.Summarize;
    const $ = (id) => document.getElementById(id);
    const maxChars = 200000; // Character limit
    const maxFileBytes = 2000000;
    const input = $('input-text');
    const rewriter = window.Rewriter.createRewriter();

    let busy = false;
    let quickSource = null; // text behind the Quick summary on screen, so the slider can redo it

    const mode = () => document.querySelector('input[name="mode"]:checked').value;
    const percent = () => Number($('length').value);
    const number = (n) => n.toLocaleString('en-US');

    // ---- Theme ----

    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

    // Storage can be blocked, for example in private windows. The page works without it.
    function savedTheme() {
        try { return localStorage.getItem('summarizer.theme'); } catch { return null; }
    }

    function applyTheme() {
        const dark = savedTheme() ? savedTheme() === 'dark' : systemDark.matches;
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        $('theme-toggle').checked = dark;
    }

    function toggleTheme() {
        const theme = $('theme-toggle').checked ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
        try { localStorage.setItem('summarizer.theme', theme); } catch { /* not remembered */ }
    }

    // ---- Controls ----

    // Update character count and enable/disable the button
    function updateControls() {
        const length = input.value.length;
        const tooLong = length > maxChars;
        const counter = $('char-counter');
        counter.textContent = `${number(countWords(input.value))} words, ${number(length)} / ${number(maxChars)} characters` +
            (tooLong ? '. Too long, please shorten it.' : '');
        counter.classList.toggle('exceeded', tooLong);

        const ai = mode() === 'ai';
        $('ai-note').hidden = !ai;
        $('length-label').textContent = `about ${percent()}% of the text` + (ai ? ', and at most a short paragraph per section' : '');
        $('summarize-btn').textContent = !ai ? 'Summarize' : rewriter.isReady() ? 'Rewrite with AI' : 'Download the model and rewrite';
        $('summarize-btn').disabled = busy || tooLong || !input.value.trim();
    }

    function setBusy(value) {
        busy = value;
        $('progress').hidden = !value;
        $('progress-bar').removeAttribute('value');
        updateControls();
    }

    function setText(text) {
        input.value = text;
        clearMessages();
        updateControls();
    }

    function clearMessages() {
        $('status').textContent = '';
        $('error').hidden = true;
        $('error').textContent = '';
    }

    function showError(text) {
        $('status').textContent = '';
        $('error').textContent = text;
        $('error').hidden = false;
    }

    // ---- Summaries ----

    // The summary goes in as text, never as HTML.
    function showSummary(summary, writtenBy, original) {
        $('output').replaceChildren(...summary.split('\n\n').map((part) => {
            const p = document.createElement('p');
            p.textContent = part;
            return p;
        }));
        $('written-by').textContent = writtenBy;
        const before = countWords(original);
        const after = countWords(summary);
        const share = before ? ` (${Math.round(100 * after / before)}%)` : '';
        $('word-count').textContent = `${number(before)} words before, ${number(after)} after${share}`;
        $('result').hidden = false;
        $('status').textContent = `Summary ready, ${number(after)} words.`;
    }

    function summarizeQuickly(text) {
        const { text: summary } = summarize(text, percent());
        if (!summary) {
            showError('There are no words to summarize in this text.');
            return;
        }
        quickSource = text;
        showSummary(summary, 'Written by: Quick mode. Every sentence is copied from your text, in the original order.', text);
    }

    async function summarizeWithAi(text) {
        if (countWords(text) < 40) {
            showError('AI rewrite needs at least 40 words. Quick mode works on shorter texts.');
            return;
        }
        const expected = window.Rewriter.DOWNLOAD_BYTES;
        let step = 'load';
        setBusy(true);
        try {
            $('status').textContent = 'Loading the AI model…';
            await rewriter.load((loaded) => {
                const bar = $('progress-bar');
                bar.max = 1;
                bar.value = Math.min(1, loaded / expected);
                const text = `Loading the AI model: ${Math.round(loaded / 1e6)} of about ${Math.round(expected / 1e6)} MB`;
                $('progress').title = text;
                // Every tenth is enough for a screen reader. The bar moves all the time.
                const tenth = Math.floor(10 * loaded / expected);
                if ($('status').dataset.tenth !== String(tenth)) $('status').textContent = text;
                $('status').dataset.tenth = tenth;
            });
            step = 'write';
            $('progress-bar').removeAttribute('value');
            const { text: summary, trimmed } = await rewriter.rewrite(text, percent(), (part, parts) => {
                $('status').textContent = parts > 1 ? `Writing part ${part} of ${parts}…` : 'Writing…';
            });
            if (!summary) throw new Error('empty summary');
            quickSource = null;
            showSummary(summary, `Written by: AI rewrite mode (${window.Rewriter.MODEL}, running in this browser). ` +
                'It uses its own words and can get facts wrong.' +
                (trimmed ? ' Your text was too long for the model, so Quick mode picked the key sentences first.' : ''), text);
        } catch (error) {
            if (error.name === 'AbortError') {
                clearMessages();
                $('status').textContent = 'Cancelled.';
            } else {
                console.error(error);
                showError(step === 'load'
                    ? 'The AI model could not be loaded. Check your connection and free memory, then try again. Quick mode still works.'
                    : 'The AI model stopped before it finished. Try again with a shorter text, or use Quick mode.');
            }
        } finally {
            delete $('status').dataset.tenth;
            setBusy(false);
        }
    }

    function summarizeText() {
        clearMessages();
        if (mode() === 'ai') summarizeWithAi(input.value);
        else summarizeQuickly(input.value);
    }

    // ---- Files, copy, download ----

    async function openFile(file) {
        if (!file) return;
        if (!/\.(txt|md|markdown)$/i.test(file.name)) return showError('Please pick a .txt or .md file.');
        if (file.size > maxFileBytes) return showError('That file is larger than 2 MB. Paste the part you need instead.');
        try {
            const text = decodeText(new Uint8Array(await file.arrayBuffer()));
            setText(/\.txt$/i.test(file.name) ? text : cleanMarkdown(text));
            $('status').textContent = `Opened ${file.name}.`;
        } catch (error) {
            showError(`${file.name} could not be read. ${error.message}`);
        }
    }

    function summaryText() {
        return [...$('output').children].map((p) => p.textContent).join('\n\n');
    }

    async function copySummary() {
        try {
            await navigator.clipboard.writeText(summaryText());
            $('status').textContent = 'Copied.';
        } catch {
            // No clipboard access. Select the summary so a manual copy is one step.
            window.getSelection().selectAllChildren($('output'));
            $('status').textContent = 'Your browser blocked copying. The summary is selected, so you can copy it yourself.';
        }
    }

    function downloadSummary() {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([summaryText() + '\n'], { type: 'text/plain;charset=utf-8' }));
        link.download = 'summary.txt';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }

    // ---- Events ----

    input.addEventListener('input', updateControls);
    $('theme-toggle').addEventListener('change', toggleTheme);
    systemDark.addEventListener('change', applyTheme);
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.addEventListener('change', updateControls);
    $('length').addEventListener('input', updateControls);
    $('length').addEventListener('change', () => {
        if (mode() === 'quick' && !busy && quickSource !== null) summarizeQuickly(quickSource);
    });
    $('summarize-btn').addEventListener('click', summarizeText);
    $('cancel-btn').addEventListener('click', () => rewriter.cancel());
    $('file-btn').addEventListener('click', () => $('file-input').click());
    $('file-input').addEventListener('change', async (event) => {
        await openFile(event.target.files[0]);
        event.target.value = ''; // so the same file can be picked again
    });
    $('sample-btn').addEventListener('click', () => setText(window.SAMPLE));
    $('clear-btn').addEventListener('click', () => {
        setText('');
        $('result').hidden = true;
        quickSource = null;
        input.focus();
    });
    $('copy-btn').addEventListener('click', copySummary);
    $('download-btn').addEventListener('click', downloadSummary);

    applyTheme();
    updateControls();
})();
