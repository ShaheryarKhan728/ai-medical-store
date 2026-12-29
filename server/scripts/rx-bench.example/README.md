# rx-bench example

Compare prescription readers on the store's own photos before picking one. Nothing here is a real
prescription, and **no images are committed**: keep your photo folder outside git (or in a folder
listed in `.gitignore`).

```bash
npm run rx-bench -w server -- \
  --images /path/to/photos \
  --labels server/scripts/rx-bench.example/labels.json \
  --providers server/scripts/rx-bench.example/providers.json \
  --out rx-bench-report.md
```

Relative paths are resolved from the folder you ran `npm` in. The run is sequential, one image at a
time, with a per-image timeout (`--timeout-ms`, default 180000). It writes `rx-bench-report.md`
(table + per-image detail) and `rx-bench-report.json` (every extracted line).

## providers.json

A list of `{name, provider, url?, model?, apiKeyEnv?, ocrPrompt?}`:

- `provider`: `ocr` (OCR model → text → our parser), `openai_compat` (vision model in JSON mode) or
  `gemini` (native Gemini API).
- `apiKeyEnv`: the *name* of the env variable that holds the key (e.g. `GEMINI_API_KEY`). Never put a
  key in this file.
- `ocrPrompt`: optional stage-1 prompt. GLM-OCR models (name contains `glm-ocr`) use
  `Text Recognition:` by default; other OCR models get a generic "transcribe exactly" prompt. Check
  each model card for its recommended prompt (PaddleOCR-VL documents task prompts such as `OCR:`;
  not verified here).
- Model names are examples: check `ollama list` / the Ollama library and the vLLM model names you
  serve. The example has three local servers (Ollama on 11434, vLLM on 8000 and 8001); delete the
  entries you don't run, otherwise they show up as errors.
- **Gemini free tier is for testing only.** Google may use free-tier data to improve its products.
  Use it only with test / non-patient images, or use a paid tier.

## labels.json

Maps an image file name to the medicines a pharmacist reads on it:
`{"rx-001.jpg": [{"name": "Augmentin", "strength": "625mg", "dosage": "1+0+1"}]}`.
`strength` and `dosage` are optional; leave them out when you can't read them either.

Scores: medicine-name recall and precision (case-insensitive, one typo allowed in words of 5+
letters, dosage forms like "Tab." ignored), plus strength and dosage accuracy on matched lines
(`BD` = `BID`, `1-0-1` = `1+0+1`, or the same doses per day).

## Collecting 30–50 photos

1. **Consent first.** Ask the customer (or use the store's own sample prescriptions). Note in your
   records that the photo is used to test software, and delete it on request.
2. **De-identify before the photo leaves the phone.** Crop out or cover the patient's name, age,
   phone number, address, CNIC and MR number. Crop the doctor's phone number too if you like. Keep
   the medicine lines, strengths, doses and durations.
3. **Mix them up.** Aim for 30–50 photos: printed and handwritten, clinic letterheads and plain
   paper, good and poor light, straight and tilted, English and Roman Urdu dosing ("subah sham"),
   children's syrups and adult tablets.
4. **Label each photo** with what a pharmacist reads, in `labels.json`. If the pharmacist can't
   read a line, leave it out.
5. **Name files simply** (`rx-001.jpg`, `rx-002.jpg`, …), never by patient name.
6. Keep the folder **out of git** and off shared drives. Only run Gemini (free tier) on photos that
   contain no patient data at all.
