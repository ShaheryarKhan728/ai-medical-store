# GLM-OCR (q8_0) on CPU: benchmark results, 2026-12-29

Machine: 4 CPU cores, 15 GB RAM, **no GPU** (a cloud Linux container, close to a typical office PC).
Runtime: Ollama 0.40, model `glm-ocr:q8_0` (0.9B parameters, 1.6 GB download, MIT licence).
Pipeline: the app's `ocr` provider. GLM-OCR transcribes with the prompt "Text Recognition:", then our parser
turns the text into medicine / strength / dosage / duration lines.

## 1. Synthetic prescriptions (36 images, 118 medicine lines), scored by `rx-bench`

| Metric | Result |
|---|---|
| Images read without error | 36 / 36 |
| Medicine name recall (one typo allowed) | **98%** |
| Name precision | 97% |
| Strength accuracy | **97%** |
| Dosage accuracy | **90%** |
| Time per new photo, CPU only | **~29 s median** (27–42 s; the first call adds ~5 s to load the model) |

Full table: `glm-ocr-q8-cpu-synthetic.md`. The `rx-bench` times in that file are 3 s because Ollama had
cached those images from an earlier run; the ~29 s figure comes from the first, uncached pass.

By handwriting difficulty, from that first pass, with strict exact-name scoring before the parser fixes below:
easy 100%, medium 97%, hard 95%, very hard (doctor-style scrawl font) 68% of names exact. Dosage was weakest on
the scrawl font ("TDS" read as "T19S").

Parser fixes added from these misses: S/s→5, O/o→0, l/I→1, z→2 in strengths ("Smg", "62Smg", "zomg");
cursive "T19S" → TDS, "8D" → BD; "Fab."/"Jab." → Tab., "Lyp." → Syp.

## 2. Real handwritten words (46 images, avi-kai dataset, MIT)

| Metric | Result |
|---|---|
| Exact | 37 / 46 (80%) |
| Close (≥ 80% similar, e.g. "Lesartan" for Losartan) | 39 / 46 (85%) |
| Medicine names (Amoxicillin, Aspirin, CalPol, Ibuprofen, Losartan, Metformin, Paracetamol) | 6/7 exact, 7/7 close |
| Blank output | 6 (all tiny crops of 40–80 px; real phone photos are far larger) |
| Time per word | 0.4 s median |

## Takeaways
- GLM-OCR q8_0 is a sound default: it fits in about 2–3 GB of RAM, needs no GPU, and reads clear to moderately
  messy handwriting well. Expect roughly half a minute per photo on a 4-core PC.
- Heavy doctor scrawl is the weak spot, mainly dosage codes. That's acceptable because the pharmacist approves
  every line. A close misread like "Rusek" or "Loprun" still maps to the right medicine through the app's
  typo-tolerant catalogue search.
- Limits: synthetic handwriting is cleaner than real doctors' writing, so treat it as an upper bound. The real
  set is single words, not full pages. Next step: add the gated HMR-65 set (CC-BY-4.0, 65 real full-page
  prescriptions) once someone accepts its terms with a Hugging Face account.
- Not run here: PaddleOCR-VL (it needs vLLM/GPU) and Qwen2.5-VL 7B (too heavy for the target PC). Gemini wasn't
  run either, because it needs his API key.
