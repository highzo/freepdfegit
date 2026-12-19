# freepdfegit

**A local PDF reader / editor / converter / OCR tool. Your files never leave the machine — works offline (except OCR).**

[English](README_EN.md) · v1.3.0 · MIT

An Acrobat-style PDF toolkit that runs entirely on your computer: really edit the text inside a PDF, export to many formats, batch watermark / page numbers, and OCR scanned pages. Everything is processed locally.

---

## Quick start

```bash
npm install
start.bat        # Windows: Electron window (portable dev build)
# or browser only: node server.js -> http://127.0.0.1:8899
```

Build: `npx electron-builder --win` -> artifacts in `release/`.

---

## What it does

### 1. Edit text inside a PDF (not just overlay)

Click "Edit content" and every line becomes an editable box: click to change text in place, font size follows the original, colors sampled from the page. Enter confirms, Esc cancels, drag to reposition. Chinese is written as **real PDF text** (system HeiTi embedded) — searchable and copyable, not an image.

Limit: in-place replacement + covering the original, not full reflow. For longer sentences use "Fit" to shrink the font. To fully remove the old text (even from copy), use "Export -> Word (image)".

### 2. Export

PNG / JPG (96-300 DPI, multi-page zipped), Word text, Word image (layout preserved), plain text, single-file HTML (viewable by sending on WeChat), CSV. Plus Ctrl+Shift+S "Save as".

### 3. The Acrobat row

| Section | Implemented |
|---|---|
| Create & edit | Create PDF, merge, organize (reorder/delete/extract), edit content, export, scan & OCR, rich media (links + real embedded attachments) |
| Forms & sign | Handwritten signature, fill existing form fields, prepare form, check signature status |
| Share & review | Single-file HTML, comment digest, annotations, stamps, side-by-side compare, measure, watermark, page numbers/headers/footers, compress, AES-256 protection, document properties, **batch** |

**Deliberately not implemented**: request e-signature (needs a server relay), certificate issuance (needs CA credentials + UKey).

### 4. OCR (recognize scanned pages)

"Scan & recognize" -> select pages -> start. Goes through the local server to a vision model (default AMD `MiniCPM-V-4.7-35B-A3B`), good Chinese accuracy. Results can be saved as TXT / Word, or "paste as searchable text layer" almost transparently over the page. Base URL / model / key are configurable in settings (stored in localStorage, local to this machine).

### 5. Batch watermark & batch tools

Batch watermark, page numbers, etc. — process many files at once and export as a package.

---

## Shortcuts

| Key | Action |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | Open / Save / Save as |
| Ctrl+F | Find |
| Ctrl+Z / Ctrl+Shift+Z | Undo / Redo |
| V T H R P I M | Select / Text / Highlight / Rect / Pen / Image / Measure |

---

## Tech stack

- Reading: **PDF.js 3.11** (`vendor/` includes 169 CJK CMaps, no tofu boxes)
- Writing: **pdf-lib 1.17 + fontkit** (Chinese font read from system `simhei.ttf` at runtime, not redistributed)
- Encryption: pdf-lib-encrypt (AES-256 / V5 R6)
- Shell: Electron 33 + local `server.js` (binds 127.0.0.1 only, random port)
- UI: hand-written HTML/CSS, no framework

```
index.html / app.js / style.css   home + editor
src/kit.js        dialogs / ZIP / DOCX / CJK font / save-as
src/content.js    parse original -> edit in place -> write back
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

Files never leave your machine. OCR is the only network feature, and it only sends the page image to the configured vision model when you click it. No telemetry, no accounts. API keys live only in browser localStorage and are not part of this repository.

## License

MIT — see [LICENSE](LICENSE). Third-party credits in [NOTICE](NOTICE).
