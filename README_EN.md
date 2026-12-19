# freepdfegit

**A local PDF reader, editor, converter and OCR tool. Your files never leave your machine — it works offline (except OCR).**

[中文](README.md) · v1.3.0 · MIT

An Acrobat-style PDF toolkit that runs entirely on your computer. Really edit the text inside a PDF, export to many formats, batch-apply watermarks and page numbers, and recognize text in scanned pages. Everything is processed locally — no upload, no account.

---

## Quick start

```bash
npm install
start.bat          # Windows: Electron window (portable dev build)
# or browser only: node server.js -> http://127.0.0.1:8899
```

Build: `npx electron-builder --win` -> artifacts land in `release/`.

---

## What it can do

### 1. Edit the text inside a PDF (not just overlay it)

Click **Edit content** and every line on the page turns into a clickable text box: click to edit in place, the font size follows the original, and text/background colors are sampled from the page. Enter confirms, Esc cancels, drag to reposition. A floating toolbar offers `A−` `A+` `Fit` `Color` `Cover` `Restore`.

Chinese text is written as **real PDF text** (system HeiTi embedded at runtime), so it stays searchable and copyable — not a flattened image.

Limitation: this is in-place replacement with the original covered up, not full paragraph reflow. For longer sentences use **Fit** to shrink the font. To remove the old text completely (so even copying won't reveal it), use **Export -> Word (image version)** or print to image first.

### 2. Save as / export

PNG / JPG (96-300 DPI, multiple pages auto-zipped), Word text version, Word image version (pixel-perfect layout), plain text, single-file HTML (just send it on WeChat and it opens), CSV tables. Plus `Ctrl+Shift+S` to save anywhere.

### 3. The Acrobat feature row

| Section | Implemented |
|---|---|
| Create & edit | Create PDF (from images/blank/text), merge, organize pages (reorder / delete / rotate / extract), edit content, export, scan & OCR, rich media (web links + **real embedded attachments**) |
| Forms & signatures | Handwritten signature, fill existing form fields (auto-detected), prepare a form (draw a fillable area), certificate status check |
| Share & review | Share as single-file HTML, send for comments (digest to Word), annotations, stamps (approved/draft/date...), compare files line by line, measure (length/area), **watermark**, page numbers / headers / footers, compress, AES-256 password protection, document properties, **batch** |

**Two things deliberately left out**, with reasons:
- **Request e-signature** — needs a server to relay signing links; a local-only tool has no such channel. Use a handwritten signature, or have the other party sign and send it back.
- **Certificate issuance** — needs CA credentials and a UKey. This tool can only check whether a document already has a signature.

### 4. OCR (recognize text in scans)

**Scan & recognize** -> select pages -> start. The local server forwards to a vision model (default AMD `MiniCPM-V-4.7-35B-A3B`); Chinese recognition is solid — it reads UI text, body text and footers together in tests.

- Results save as TXT / Word
- Or "paste as searchable text layer": lay the recognized text nearly transparently back onto the page so it becomes searchable and copyable

Base URL / model / key are configurable in settings (stored in localStorage, tied to this machine only).

### 5. Batch watermark / batch tools

Batch watermark, page numbers and more — process many files in one pass and export as a package.

---

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | Open / Save / Save as |
| Ctrl+F | Find |
| Ctrl+Z / Ctrl+Shift+Z | Undo / Redo |
| V T H R P I M | Select / Text / Highlight / Rectangle / Pen / Image / Measure |
| Enter / Esc while editing | Confirm / Cancel |

---

## Tech stack

- **Reading**: PDF.js 3.11 (`vendor/` ships 169 CJK CMaps, so Chinese never renders as boxes)
- **Writing**: pdf-lib 1.17 + fontkit (Chinese font read from the system's `simhei.ttf` at runtime, not redistributed)
- **Encryption**: pdf-lib-encrypt (AES-256 / V5 R6)
- **Shell**: Electron 33 + a local `server.js` (binds 127.0.0.1 only, random port)
- **UI**: hand-written HTML/CSS, no framework

```
index.html / app.js / style.css   home panel + editor skeleton
src/kit.js        dialogs / ZIP / DOCX / CJK font / Save-as
src/content.js    parse original text -> edit in place -> write back to PDF
src/exporting.js  image / Word / TXT / HTML / compress / encrypt
src/ocr.js        scan recognition
src/tools.js      stamps/watermark/page numbers/compare/measure/forms/links/attachments/compress/password/properties/batch
src/ui.js         home-editor switching, menus
server.js         local service (static + save + font + OCR proxy)
main.js           Electron main process
vendor/           PDF.js / pdf-lib / fontkit / encryption core
```

---

## Privacy

Files never leave your machine. OCR is the only feature that needs the network, and it only fires when you click it, sending the page image to the vision model you configured. No telemetry, no analytics, no account system. API keys are stored only in browser localStorage and are not part of this repository.

## License

MIT — see [LICENSE](LICENSE). Third-party library credits in [NOTICE](NOTICE).
