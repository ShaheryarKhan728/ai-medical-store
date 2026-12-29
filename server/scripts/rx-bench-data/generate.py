#!/usr/bin/env python3
"""
Generate synthetic Pakistani-style prescriptions (nuskhas) with known answers, for benchmarking
prescription-reading models. Everything is fictional: doctors, clinics, patients and phone numbers.
No real patient data is used.

Usage:  python3 generate.py [--count 40] [--seed 7] [--out synthetic]
Needs:  pip install pillow
Fonts:  downloaded from Google Fonts on first run into ./fonts (see FONTS for licences).
Writes: <out>/rx-001.jpg ... and <out>/labels.json  ({file: [{name, strength, dosage, durationDays}]})
"""
import argparse, json, os, random, re, urllib.request
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))

# family -> licence. Fetched via the Google Fonts CSS API.
FONTS = {
    "Kalam": "OFL-1.1",                 # easy: neat print-like handwriting
    "Caveat": "OFL-1.1",                # medium
    "Reenie Beanie": "OFL-1.1",         # medium-hard
    "Nothing You Could Do": "OFL-1.1",  # hard
    "Homemade Apple": "Apache-2.0",     # hard, cursive
    "Dawning of a New Day": "OFL-1.1",  # very hard, doctor-like scrawl
}
DIFFICULTY = {"Kalam": "easy", "Caveat": "medium", "Reenie Beanie": "medium", "Nothing You Could Do": "hard",
              "Homemade Apple": "hard", "Dawning of a New Day": "very_hard"}
PRINT_FONT = "DejaVuSans.ttf"

# Common Pakistani brands (brand, strength, form). Brand names are only used as text.
MEDS = [
    ("Panadol", "500mg", "Tab"), ("Brufen", "400mg", "Tab"), ("Norvasc", "5mg", "Tab"), ("Amlopin", "5mg", "Tab"),
    ("Glucophage", "500mg", "Tab"), ("Neodipar", "500mg", "Tab"), ("Getryl", "2mg", "Tab"), ("Concor", "5mg", "Tab"),
    ("Thyroxin", "50mcg", "Tab"), ("Risek", "20mg", "Cap"), ("Loprin", "75mg", "Tab"), ("Lipiget", "10mg", "Tab"),
    ("Augmentin", "625mg", "Tab"), ("Calamox", "625mg", "Tab"), ("Sunny D", "200000IU", "Cap"), ("Hydryllin", "", "Syp"),
    ("Surbex Z", "", "Tab"), ("Flagyl", "400mg", "Tab"), ("Arinac", "", "Tab"), ("Ponstan", "250mg", "Tab"),
    ("Motilium", "10mg", "Tab"), ("Ventolin", "", "Inh"), ("Zyrtec", "10mg", "Tab"), ("Klaricid", "500mg", "Tab"),
    ("Cobolmin", "", "Inj"), ("Nexum", "40mg", "Cap"), ("Xynosine", "", "Syp"), ("Gravinate", "50mg", "Tab"),
]
DOSES = ["1+0+1", "1+1+1", "0+0+1", "1+0+0", "BD", "TDS", "OD", "HS", "1-0-1", "1 tab at night"]
DURATIONS = [(5, "x 5 days"), (7, "1/52"), (14, "2/52"), (30, "1/12"), (3, "x 3 days"), (10, "x 10 days"), (None, "")]
DOCTORS = ["Dr. Ayesha Kamran", "Dr. Usman Tariq", "Dr. Farah Siddiqui", "Dr. Bilal Ahmed", "Dr. Nadia Rehman", "Dr. Hamza Qureshi"]
CLINICS = ["Al-Shifa Clinic, Gulberg, Lahore", "City Care Clinic, Saddar, Karachi", "Family Health Centre, G-9, Islamabad",
           "Rehman Medical Clinic, Satellite Town, Rawalpindi", "Noor Clinic, Peoples Colony, Faisalabad"]
PATIENTS = ["Ali Raza", "Sana Bibi", "Imran Ali", "Hina Khan", "Kashif Mehmood", "Rabia Noor", "Zubair Ahmad", "Maryam Iqbal"]

def font_path(family: str) -> str:
    d = os.path.join(HERE, "fonts"); os.makedirs(d, exist_ok=True)
    p = os.path.join(d, family.replace(" ", "") + ".woff")
    if not os.path.exists(p):
        ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/80 Safari/537.36 Edge/18"  # returns .woff URLs
        css = urllib.request.urlopen(urllib.request.Request(
            "https://fonts.googleapis.com/css?family=" + family.replace(" ", "+"), headers={"User-Agent": ua})).read().decode()
        url = re.search(r"url\((https://fonts\.gstatic\.com[^)]+)\)", css).group(1)
        urllib.request.urlretrieve(url, p)
    return p

def print_font(size):
    for cand in [PRINT_FONT, "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "arial.ttf"]:
        try: return ImageFont.truetype(cand, size)
        except OSError: pass
    return ImageFont.load_default()

def wobble_text(img, xy, text, font, fill, rng, max_rot=2.0):
    """Draw text on its own layer, slightly rotated, to look hand-written."""
    w = int(font.getlength(text)) + 40; h = int(font.size * 1.8)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(layer).text((20, 10), text, font=font, fill=fill)
    layer = layer.rotate(rng.uniform(-max_rot, max_rot), resample=Image.BICUBIC, expand=True)
    img.alpha_composite(layer, (int(xy[0]), int(xy[1])))

def make(i: int, rng: random.Random, family: str):
    W, H = 1100, 1500
    paper = (rng.randint(240, 252), rng.randint(238, 250), rng.randint(225, 240), 255)
    img = Image.new("RGBA", (W, H), paper)
    d = ImageDraw.Draw(img)
    # printed letterhead (fictional)
    doc, clinic = rng.choice(DOCTORS), rng.choice(CLINICS)
    d.text((60, 40), doc, font=print_font(42), fill=(20, 40, 110))
    d.text((60, 95), "MBBS, FCPS (Medicine)  ·  PMDC Reg. 12345-P", font=print_font(24), fill=(60, 60, 60))
    d.text((60, 128), clinic + "  ·  Ph: 042-0000000", font=print_font(22), fill=(60, 60, 60))
    d.line((50, 170, W - 50, 170), fill=(20, 40, 110), width=3)
    hand = ImageFont.truetype(font_path(family), rng.randint(46, 58))
    ink = rng.choice([(20, 30, 120, 255), (15, 15, 15, 255), (30, 50, 150, 255)])
    wobble_text(img, (60, 190), f"Name: {rng.choice(PATIENTS)}   Age: {rng.randint(18, 80)}y", hand, ink, rng)
    wobble_text(img, (W - 380, 190), f"Date: {rng.randint(1, 28)}/{rng.randint(1, 12)}/26", hand, ink, rng)
    d.text((60, 290), "Rx", font=print_font(64), fill=(20, 40, 110))
    meds = rng.sample(MEDS, rng.randint(2, 4))
    labels, y = [], 390
    for n, (brand, strength, form) in enumerate(meds, 1):
        dose = rng.choice(DOSES) if form not in ("Inh", "Inj") else rng.choice(["SOS", "OD", "2 puffs BD"])
        days, dur = rng.choice(DURATIONS)
        if form == "Syp": dose = rng.choice(["2 tsp TDS", "1 tsp BD"])
        line = f"{n}. {form}. {brand} {strength}".rstrip()
        wobble_text(img, (80 + rng.randint(-10, 20), y), line, hand, ink, rng)
        wobble_text(img, (140 + rng.randint(-10, 30), y + int(hand.size * 1.2)), f"{dose}  {dur}".strip(), hand, ink, rng)
        y += int(hand.size * 2.9) + rng.randint(0, 30)
        labels.append({"name": brand, "strength": strength or None, "dosage": dose, "durationDays": days})
    # signature scribble
    pts = [(W - 360 + k * 12, 1300 + rng.randint(-25, 25)) for k in range(22)]
    d.line(pts, fill=ink[:3], width=3)
    d.text((W - 360, 1350), "Signature", font=print_font(20), fill=(90, 90, 90))
    # photo-like degradation: tilt, blur, noise, uneven light
    out = img.convert("RGB").rotate(rng.uniform(-3, 3), resample=Image.BICUBIC, fillcolor=(200, 200, 195))
    if rng.random() < 0.6: out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.2)))
    shade = Image.linear_gradient("L").resize(out.size).rotate(rng.choice([0, 90, 180, 270]))
    out = Image.composite(out, Image.blend(out, Image.new("RGB", out.size, (120, 115, 100)), 0.35), shade.point(lambda v: 160 + v * 95 // 255))
    out = out.resize((W * 3 // 4, H * 3 // 4))
    return out, labels

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=40)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default=os.path.join(HERE, "synthetic"))
    a = ap.parse_args()
    rng = random.Random(a.seed)
    os.makedirs(a.out, exist_ok=True)
    families = list(FONTS)
    labels, meta = {}, {}
    for i in range(1, a.count + 1):
        fam = families[(i - 1) % len(families)]
        img, lab = make(i, rng, fam)
        name = f"rx-{i:03d}.jpg"
        img.save(os.path.join(a.out, name), quality=82)
        labels[name] = lab
        meta[name] = {"font": fam, "fontLicence": FONTS[fam], "difficulty": DIFFICULTY[fam]}
    with open(os.path.join(a.out, "labels.json"), "w") as f: json.dump(labels, f, indent=1)
    with open(os.path.join(a.out, "meta.json"), "w") as f: json.dump(meta, f, indent=1)
    print(f"wrote {a.count} prescriptions to {a.out}")

if __name__ == "__main__":
    main()
