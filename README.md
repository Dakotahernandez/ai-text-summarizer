# AI Text Summarizer

A web page that shortens a text. It runs in the browser with no server, no account and no API key, and your text is never uploaded.

![Quick mode summarizing the built-in sample](docs/screenshot.png)

## Two ways to summarize
**Quick** picks the key sentences and copies them unchanged, in their original order. It is ready at once and works offline.

**AI rewrite** runs a small summarization model, `distilbart-cnn-6-6`, on your own device and writes in its own words. It is optional.
- The first use downloads about 290 MB, and only after you press the button. Your browser usually keeps it for next time.
- It was trained on English news, so it suits English articles best. It can get facts wrong, so check it against the original.
- It can be slow, and a phone with little memory may not manage it.
- Texts longer than about 9,500 characters are first cut down with Quick mode. The page says so when it happens.

Every summary says which mode wrote it.

## Other features
- Up to 200,000 characters, pasted or opened from a `.txt` or `.md` file. Markdown marks are removed.
- A length slider from 10% to 60% of the text.
- Word counts before and after, copy, and download as a text file.
- Light and dark mode. It follows your system until you choose, then remembers.

## Run it
Download or clone the repo and open `index.html` in a browser. That is all.

```bash
git clone https://github.com/Dakotahernandez/ai-text-summarizer.git
```

If AI rewrite does not load when the page is opened from disk, serve the folder with `python3 -m http.server` and open http://localhost:8000.

## Put it on GitHub Pages
1. On GitHub, open the repo's **Settings**, then **Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Choose the `master` branch and the `/ (root)` folder, then **Save**.
4. After a minute or two the page is at https://dakotahernandez.github.io/ai-text-summarizer/

## How it works
Quick mode splits the text into sentences, allowing for abbreviations, initials and decimals. It turns each sentence into TF-IDF word weights and ranks them with TextRank, where a sentence scores well if it shares words with other sentences that score well. Sentences near the start get a small lift, and very short ones, questions and ones that open with words like "however" or "this" get marked down. It then takes the best sentence, lowers whatever repeats it, and goes on until the length is used up.

AI rewrite uses [transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 (pinned) from cdn.jsdelivr.net and the [model](https://huggingface.co/Xenova/distilbart-cnn-6-6) from huggingface.co. Longer texts go through it in up to four parts.

How the text stays on your device:
- Quick mode makes no requests at all.
- The AI runs in a worker that downloads the model, switches off its own network access, and only then receives your text.
- The page has a Content Security Policy that blocks connections to any site other than the two download sites.
- The page tests check that every request in AI mode is a plain download with none of the text in it.

## Files
| File | What is in it |
| --- | --- |
| `index.html`, `style.css` | The page and its look |
| `script.js` | Buttons, files, and putting results on the page |
| `summarize.js` | Quick mode, word counts and Markdown cleanup |
| `ai.js` | AI rewrite mode |
| `sample.js` | The made-up sample story |

## Tests
```bash
node --test
```

This needs Node 22 or newer and installs nothing. GitHub Actions also drives the real page in Chrome, using `browser/check-page.js`. The top of that file says how to run it yourself. The tests do not download the 290 MB model. They use a stand-in for it, and separately check that the real library starts and asks for the right files.
