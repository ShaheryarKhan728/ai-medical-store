#!/usr/bin/env bash
# Turn narration.ur.json into one MP3 per scene with edge-tts (free Microsoft neural voices,
# ur-PK-AsadNeural by default). Needs: pip install edge-tts; ffprobe. Writes <out>/<id>.mp3 and
# <out>/durations.json. Set EDGE_TTS_PROXY if your network needs a proxy.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/.narration}"
mkdir -p "$out"
python3 - "$here/narration.ur.json" "$out" <<'PY'
import json, os, subprocess, sys
cfg = json.load(open(sys.argv[1])); out = sys.argv[2]
proxy = os.environ.get("EDGE_TTS_PROXY")
durations = {}
for key, text in cfg["lines"].items():
    path = os.path.join(out, key + ".mp3")
    if not os.path.exists(path):
        cmd = ["edge-tts", "--voice", cfg["voice"], "--rate", "+0%", "--text", text, "--write-media", path]
        if proxy: cmd[1:1] = ["--proxy", proxy]
        subprocess.run(cmd, check=True, capture_output=True)
    d = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], capture_output=True, text=True, check=True).stdout
    durations[key] = round(float(d), 2)
json.dump(durations, open(os.path.join(out, "durations.json"), "w"), indent=1)
print(f"{len(durations)} clips, {sum(durations.values()):.0f} s of narration in {out}")
PY
