# Demo video

`ai-medical-store-demo.mp4`: a 4-minute walkthrough with an **Urdu voiceover** (free Microsoft neural voice
ur-PK-AsadNeural via edge-tts), recorded with Playwright on the seeded demo store
("Shifa Medical Store, Lahore"). All customers, doctors and prescriptions in it are fictional.

What it shows:
- Home, then a counter sale: Norvasc 1 dabba, Rx check by the pharmacist, daily dose → refill reminder, put on khata.
- The Aaj 9 AM refill list, then the WhatsApp button turning into "Bheja".
- The WhatsApp bot: greeting, then "Panadol 2 patte aur do dabbi ORS", then the bill, delivery, JazzCash, and the OTP confirmation.
- The prescription flow: "Norvasc 5 ka 1 patta", the nuskha photo, and the pharmacist queue.
- The expiry radar, stock, khata, the POS link (Excel upload), reports and settings.
- The phone view.

Customer scenes are shown from the customer's side, in the WhatsApp-style phone view (`/chats?view=customer`).

Re-record it: start the app (`npm run dev`, fresh `npm run seed`), make the voice clips with
`scripts/demo-video/make-narration.sh` (`pip install edge-tts`; script text in `narration.ur.json`), then run
`node scripts/demo-video/record.mjs --out docs/demo --narration scripts/demo-video/.narration`. This needs Playwright (`npm run e2e` setup); ffmpeg is
optional and turns the recording into one MP4.
