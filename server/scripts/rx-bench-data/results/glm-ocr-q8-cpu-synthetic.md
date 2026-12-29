# Prescription-reading benchmark

36 images · 2026-12-29T19:16:48.019Z

| Provider | Mode | Model | OK | Errors | Name recall | Name precision | Strength acc. | Dosage acc. | Mean ms | Median ms |
|---|---|---|---|---|---|---|---|---|---|---|
| glm-ocr (Ollama, CPU) | ocr | glm-ocr:q8_0 | 36/36 | 0 | 98% | 97% | 97% | 90% | 2972 | 3048 |

Name recall = expected medicines found; precision = extracted lines that are expected medicines (case-insensitive, one typo allowed in words of 5+ letters). Strength and dosage accuracy are over matched lines that have a labelled strength/dosage.

## glm-ocr (Ollama, CPU)

| Image | Result | ms | Lines | Missed |
|---|---|---|---|---|
| rx-001.jpg | ok | 2800 | Calamox 625mg 1+1+1; Norvasc 5mg 1 tab at night; Concor 5mg 1-0-1 |  |
| rx-002.jpg | ok | 3205 | Norvasc 5mg 0+0+1; Amlopin 5mg 1+1+1; Surbex Z 1 tab at night; Calamox 625mg BD |  |
| rx-003.jpg | ok | 2508 | Glucophage 500mg 0+0+1; Norvasc 5mg 0+0+1 |  |
| rx-004.jpg | ok | 3091 | Augmentin 625mg TDS; Glucophage 500mg HS; Motilium 10mg BD; Thyroxin 50mcg 1-0-1 |  |
| rx-005.jpg | ok | 2849 | Lipiget 10mg 1+0+0; Norvasc 5mg 1 tab at night; Concor 5mg 1+1+1; Amlopin 5mg |  |
| rx-006.jpg | ok | 3206 | Calamox 625mg TDS; Xynosine 2 tsp TDS; Glucophage 500mg 1+0+1; Brufen 400mg 1+1+1 |  |
| rx-007.jpg | ok | 2293 | Augmentin 625mg TDS; Sunny D 1+1+1 |  |
| rx-008.jpg | ok | 2483 | Xynosine 2 tsp TDS; Calamox 625mg 1+1+1 |  |
| rx-009.jpg | ok | 2447 | Thyroxin 50mcg 1+0+1; Brufen 400mg HS |  |
| rx-010.jpg | ok | 3099 | Loprin 75mg 1+0+0; Concor 5mg 1-0-1; Brufen 400mg 1+1+1; RiseK 20mg 1+0+0 |  |
| rx-011.jpg | ok | 3092 | Panadol 500mg 1+0+0; Motilium 10mg 1-0-1; Flagyl 400mg; Ventolin |  |
| rx-012.jpg | ok | 2625 | Xynosine 1 tsp BID; Surbex Z 0+0+1 |  |
| rx-013.jpg | ok | 3098 | Norvasc 5mg BD; Lipiget 10mg 0+0+1; Calamox 625mg OD; Cobolmin 2 puffs BD |  |
| rx-014.jpg | ok | 3258 | Getryl 2mg TDS; Concor 5mg 1+0+0; Norvasc 5mg 1+0+0; Neodipar 500mg TDS |  |
| rx-015.jpg | ok | 2849 | Norvasc 5mg 1+0+1; Flagyl 400mg BD; Cobolmin SOS |  |
| rx-016.jpg | ok | 3048 | Getryl 2mg BD; Panadol 500mg BD; Nexum 40mg BD |  |
| rx-017.jpg | ok | 2685 | Norvasc 5mg 1+1+1; Thyroxin 50mcg 1+0+0 |  |
| rx-018.jpg | ok | 3163 | Loprun 75mg 1 tab at night; Thyroxin 50mcg 1+1+1; Rusek 20mg; Panadol 500mg |  |
| rx-019.jpg | ok | 3418 | Concor 5mg 1+1+1; Klaricid 500mg BD; Flagyl 400mg 0+0+1; Gravinate 50mg BD |  |
| rx-020.jpg | ok | 3565 | Getryl 2mg OD; Xynosine 1 tsp BD; Panadol 500mg 1-0-1; Coprin 75mg BD |  |
| rx-021.jpg | ok | 2932 | Cobolmin; Nexum 40mg; Getryl zmg 1+0+0 |  |
| rx-022.jpg | ok | 2781 | Sunny D 1 tab at night; Concor 5mg 1+1+1; Cobolmin 2 puffs BD |  |
| rx-023.jpg | ok | 3251 | Hydryllin; Hetryl 2mg BD; Arinac 1+1+1; Thyroxin 50mcg 1-0-1 |  |
| rx-024.jpg | ok | 3115 | Matilum 10mg TDS; Brufen 400mg BID; Panadol 500mg 0+0+1; Arunac 0+0+1 | Motilium |
| rx-025.jpg | ok | 3367 | Brufen 400mg 1-0-1; Klaricid 500mg HS; Nexum 40mg 1+1+1; Hydryllin 1 tsp BD |  |
| rx-026.jpg | ok | 2549 | Amlopin 5mg 0+0+1; Ponstan 250mg 1+0+1 |  |
| rx-027.jpg | ok | 3226 | Surbex Z 1 tab at night; Hydryllin 1 tsp BD; Gravinate 50mg 1+1+1; Risek 20mg BD |  |
| rx-028.jpg | ok | 2832 | Calamox 625mg 0+0+1; Flagyl 400mg 1 tab at night; Surbex Z HS |  |
| rx-029.jpg | ok | 2820 | Hetryl 2mg 1+1+1; Amlopin 5mg; Motilium 10mg 0+0+1 |  |
| rx-030.jpg | ok | 3435 | Sparnate 50mg 1+0+1; Neodipar 500mg 1+0+0; Motilum 10mg 1 tab at night; Loprin 75mg; IHS | Gravinate |
| rx-031.jpg | ok | 3234 | Concor 5mg OD; Xynosine 2 tsp TDS; Glucophage 500mg 0+0+1; Lipiget 10mg BD |  |
| rx-032.jpg | ok | 3345 | Nexum 40mg 1+0+0; Motilium 10mg 1+1+1; Xynosine 2 tsp TDS; Risek 20mg HS |  |
| rx-033.jpg | ok | 2846 | Cobolmin SOS; Surbex Z BD; Flagyl 400mg 1-0-1 |  |
| rx-034.jpg | ok | 2570 | Calamox 625mg 1+1+1; Cobolmin 2 puffs BD |  |
| rx-035.jpg | ok | 2336 | Ventolin; Amlopin 5mg 1 tab at night |  |
| rx-036.jpg | ok | 3571 | Neodipar 500mg HS; Slucophage 500mg HS; Nexum 40mg 1 tab at night; Amlopin 5mg 1+0+1 |  |
