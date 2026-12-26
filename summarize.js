// Quick mode. Picks whole sentences out of a text, with no model and no network.
// Loaded by index.html as window.Summarize, and by the tests with require().
(function (root) {
    'use strict';

    // ---- Text to sentences ----

    // A full stop after these does not end a sentence.
    const TITLES = new Set(('mr mrs ms dr prof rev hon sr jr st gen col capt lt sgt cmdr adm gov sen rep pres ' +
        'vs e.g i.e cf al approx est dept fig figs eq vol pp ch sec ed eds').split(' '));
    // These end one only when the next word looks like a fresh start.
    const MAYBE = new Set(('etc inc ltd co corp llc bros no a.m p.m am pm ave blvd rd mt ft u.s u.k u.n e.u d.c ph.d m.d b.a m.a b.s m.s ' +
        'jan feb mar apr jun jul aug sep sept oct nov dec').split(' '));
    // After U.S. or Inc., one of these with a capital starts a new sentence. A name does not.
    const STARTERS = new Set(('the a an this that these those it its he she they we i you his her their our my in on at by for from ' +
        'with to as if when while after before since although though because but and so or however there here what who why how ' +
        'where which most many some several all both each every no not one two three then also still yet now today').split(' '));
    const CLOSERS = '"\'”’)]»';
    const OPENERS = '"\'“‘([«';

    function isSentenceEnd(text, start, stop, next) {
        const mark = text[stop];
        const following = text.slice(next).replace(/^["'“‘([«]+/, '');
        if (!following) return true;
        if (/^\p{Ll}/u.test(following)) return false; // "Yahoo! is", "etc. and", "...then"
        if (mark !== '.') return true;

        const word = /[^\s"'“‘([«—–]*$/u.exec(text.slice(start, stop))[0].toLowerCase();
        const nextWord = (/^[\p{L}\p{N}'’]+/u.exec(following) || [''])[0].toLowerCase();
        if (/^\p{L}$/u.test(word)) return word === 'i' && STARTERS.has(nextWord); // initials: J. Smith
        if (word === 'no' || word === 'nos') return !/^\d/.test(following); // No. 5
        if (TITLES.has(word)) return false;
        if (MAYBE.has(word) || /^(\p{L}\.)+\p{L}$/u.test(word)) return STARTERS.has(nextWord);
        // "3. Mix well" at the very start of a sentence is a list number.
        if (/^\d{1,3}$/.test(word) && text.slice(start, stop).trim() === word) return false;
        return true;
    }

    function splitSentences(text) {
        const sentences = [];
        let start = 0;
        for (let i = 0; i < text.length; i++) {
            const wide = '。！？'.includes(text[i]);
            if (!wide && !'.!?…'.includes(text[i])) continue;
            let stop = i; // last character of a run such as ... or ?!
            while ('.!?…。！？'.includes(text[stop + 1] || ' ')) stop++;
            let end = stop + 1;
            while (end < text.length && CLOSERS.includes(text[end])) end++;
            i = end - 1;
            let next = end;
            while (/\s/.test(text[next] || '')) next++;
            // No space after the mark: 3.5, example.com, v1.2. Not a sentence end.
            if (!wide && next === end && next < text.length) continue;
            if (!wide && !isSentenceEnd(text, start, stop, next)) continue;
            sentences.push(text.slice(start, end).trim());
            start = next;
            i = Math.max(i, next - 1);
        }
        sentences.push(text.slice(start).trim());
        return sentences.filter((s) => /[\p{L}\p{N}]/u.test(s));
    }

    // Blank lines separate paragraphs, bullets stand alone, other line breaks are just wrapping.
    function splitBlocks(text) {
        const blocks = [];
        for (const chunk of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
            let block = '';
            for (const line of chunk.split('\n')) {
                const bullet = /^\s*(?:[-*•‣–]|\d{1,3}[.)])\s+/.exec(line);
                if (bullet) {
                    blocks.push(block);
                    block = line.slice(bullet[0].length);
                } else {
                    block += ' ' + line;
                }
            }
            blocks.push(block);
        }
        return blocks.map((b) => b.replace(/\s+/g, ' ').trim()).filter(Boolean);
    }

    // Removes Markdown marks, keeps the words. Code blocks and tables are dropped.
    function cleanMarkdown(text) {
        return text.replace(/\r\n?/g, '\n')
            .replace(/^---\n[\s\S]*?\n---\n/, '')
            .replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1.*$|$(?![\s\S]))/gm, '\n')
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/^[ \t]*\|.*$/gm, '')
            .replace(/^ {0,3}(?:[-*_] *){3,}$/gm, '\n')
            .replace(/^ {0,3}#{1,6}\s+(.*?)\s*#*$/gm, '\n$1\n')
            .replace(/^(?:[ \t]*> ?)+/gm, '')
            .replace(/^ {0,3}\[[^\]]+\]:\s+\S+.*$/gm, '')
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
            .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
            .replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2')
            .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1$2')
            .replace(/(^|\W)_(?=\S)([^_\n]+?)_(?!\w)/g, '$1$2')
            .replace(/`([^`\n]+)`/g, '$1')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    // ---- Words ----

    const STOPWORDS = new Set(('a about above after again against all also am an and any are as at be because been before being below ' +
        'between both but by can could did do does doing down during each even few for from further had has have having he her here hers ' +
        'him his how however i if in into is it its itself just like many may me might more most much must my no nor not now of off on ' +
        'once one only or other our out over own said same say says she should since so some still such than that the their them then ' +
        'there these they this those through to too under until up upon us very was we were what when where which while who whom whose ' +
        'why will with within without would yet you your').split(' '));

    const WORD = /[\p{L}\p{N}]+(?:['’.,-][\p{L}\p{N}]+)*/gu;
    const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

    function countWords(text) {
        // Chinese and Japanese do not put spaces between words, so ask the browser where they are.
        if (UNSPACED.test(text) && typeof Intl.Segmenter === 'function') {
            let count = 0;
            for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
                if (part.isWordLike) count++;
            }
            return count;
        }
        return (text.match(WORD) || []).length;
    }

    // Rough stemming, so "summary" and "summaries" or "rise" and "rising" count as one.
    function stem(word) {
        if (word.length < 5 || !/^[a-z]+$/.test(word)) return word;
        return word
            .replace(/(?:'|’)s$/, '')
            .replace(/ies$/, 'y')
            .replace(/(ss|sh|ch|x)es$/, '$1')
            .replace(/([^s])s$/, '$1')
            .replace(/(.{3,})(?:ing|ed)$/, '$1')
            .replace(/([b-df-hj-km-np-rtv-z])\1$/, '$1')
            .replace(/(.{3,})e$/, '$1');
    }

    function terms(sentence) {
        const found = [];
        for (const word of sentence.toLowerCase().replace(/['’]s\b/g, '').match(WORD) || []) {
            if (UNSPACED.test(word)) {
                for (let i = 0; i < word.length - 1; i++) found.push(word.slice(i, i + 2));
            } else if (!STOPWORDS.has(word.replace('’', "'")) && !/n['’]t$/.test(word)) {
                found.push(stem(word));
            }
        }
        return found;
    }

    // ---- Scoring ----

    // One unit-length TF-IDF vector per sentence.
    function vectorize(sentences) {
        const counts = sentences.map((s) => {
            const tally = new Map();
            for (const term of terms(s)) tally.set(term, (tally.get(term) || 0) + 1);
            return tally;
        });
        const usedIn = new Map();
        for (const tally of counts) for (const term of tally.keys()) usedIn.set(term, (usedIn.get(term) || 0) + 1);
        return counts.map((tally) => {
            let length = 0;
            for (const [term, n] of tally) {
                const weight = (1 + Math.log(n)) * Math.log(1 + sentences.length / usedIn.get(term));
                tally.set(term, weight);
                length += weight * weight;
            }
            length = Math.sqrt(length) || 1;
            for (const [term, weight] of tally) tally.set(term, weight / length);
            return tally;
        });
    }

    function similarity(a, b) {
        if (a.size > b.size) [a, b] = [b, a];
        let sum = 0;
        for (const [term, weight] of a) if (b.has(term)) sum += weight * b.get(term);
        return sum;
    }

    // TextRank: a sentence matters when it shares words with other sentences that matter.
    function rank(vectors) {
        const n = vectors.length;
        const links = vectors.map(() => []);
        const totals = new Array(n).fill(0);
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const weight = similarity(vectors[i], vectors[j]);
                if (weight < 0.03) continue;
                links[i].push([j, weight]);
                links[j].push([i, weight]);
                totals[i] += weight;
                totals[j] += weight;
            }
        }
        let scores = new Array(n).fill(1);
        for (let round = 0; round < 40; round++) {
            const next = links.map((edges) => {
                let sum = 0;
                for (const [j, weight] of edges) sum += scores[j] * weight / totals[j];
                return 0.15 + 0.85 * sum;
            });
            const change = Math.max(...next.map((score, i) => Math.abs(score - scores[i])));
            scores = next;
            if (change < 0.0001) break;
        }
        return scores;
    }

    // Openers that lean on the sentence before them read badly on their own.
    const LEANS = /^["'“‘(]*(?:he|she|it|they|this|that|these|those|however|but|and|so|also|then|instead|moreover|furthermore|for example|for instance|as a result|in addition|on the other hand)\b/i;

    function pickSentences(text, percent) {
        const units = [];
        for (const block of splitBlocks(text)) {
            const sentences = splitSentences(block);
            // A short line on its own with no closing mark is a heading.
            const heading = sentences.length === 1 && !/[.!?…。！？:;,]["'”’)\]»]*$/.test(block) && countWords(block) <= 12;
            sentences.forEach((sentence, i) => units.push({ text: sentence, first: i === 0, heading, words: countWords(sentence) }));
        }
        let candidates = units.filter((unit) => !unit.heading);
        if (!candidates.length) candidates = units;
        if (candidates.length <= 1) return candidates;

        const vectors = vectorize(candidates.map((unit) => unit.text));
        const scores = rank(vectors);
        const top = Math.max(...scores);
        candidates.forEach((unit, i) => {
            let score = scores[i] / top;
            if (i === 0) score *= 1.35;
            else if (i < candidates.length * 0.1) score *= 1.15;
            else if (unit.first) score *= 1.08;
            if (i === candidates.length - 1) score *= 1.05;
            if (unit.words < 6) score *= 0.5;
            if (unit.words > 45) score *= 0.8;
            if (/\?["'”’)]*$/.test(unit.text)) score *= 0.6;
            if (LEANS.test(unit.text)) score *= 0.8;
            unit.score = score;
            unit.index = i;
            unit.overlap = 0;
        });

        // Take the best sentence, mark down whatever repeats it, take the next, until the length is used up.
        const budget = candidates.reduce((sum, unit) => sum + unit.words, 0) * percent / 100;
        const left = new Set(candidates);
        const chosen = [];
        let used = 0;
        const value = (unit) => 0.7 * unit.score - 0.6 * unit.overlap;
        while (left.size) {
            let best = null;
            for (const unit of left) if (!best || value(unit) > value(best)) best = unit;
            left.delete(best);
            if (best.overlap > 0.95) continue; // says the same thing word for word
            // Going a little over is fine. If this one is far too long, stop when the summary is nearly
            // full, or let a shorter sentence have its chance.
            if (chosen.length && used + best.words > budget * 1.1) {
                if (used > budget * 0.7) break;
                continue;
            }
            chosen.push(best);
            used += best.words;
            for (const unit of left) {
                unit.overlap = Math.max(unit.overlap, similarity(vectors[unit.index], vectors[best.index]));
            }
            if (used >= budget) break;
        }
        return chosen.sort((a, b) => a.index - b.index);
    }

    // percent: about how much of the text to keep, counted in words.
    function summarize(text, percent = 25) {
        const sentences = pickSentences(text, percent).map((unit) => unit.text);
        return { text: sentences.join(' '), sentences };
    }

    // Bytes of an uploaded file to text. Older Windows files are not UTF-8, so try that second.
    function decodeText(bytes) {
        const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
        if (utf16) return new TextDecoder(utf16).decode(bytes);
        if (bytes.includes(0)) throw new Error('This does not look like a text file.');
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
            return new TextDecoder('windows-1252').decode(bytes);
        }
    }

    const Summarize = { splitSentences, splitBlocks, cleanMarkdown, countWords, decodeText, summarize };

    if (typeof module === 'object' && module.exports) module.exports = Summarize;
    else root.Summarize = Summarize;
})(globalThis);
