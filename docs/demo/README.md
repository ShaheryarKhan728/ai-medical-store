# Demo video

`ai-medical-store-demo.mp4`: a 2-minute walkthrough, recorded with Playwright on the seeded demo store
("Shifa Medical Store, Lahore"). All customers, doctors and prescriptions in it are fictional.

What it shows:
- Home, then a counter sale: Norvasc 1 dabba, Rx check by the pharmacist, daily dose → refill reminder, put on khata.
- The Aaj 9 AM refill list, then the WhatsApp button turning into "Bheja".
- The WhatsApp bot: greeting, then "Panadol 2 patte aur do dabbi ORS", then the bill, delivery, JazzCash, and the OTP confirmation.
- The prescription flow: "Norvasc 5 ka 1 patta", the nuskha photo, and the pharmacist queue.
- The expiry radar, stock, khata, the POS link (Excel upload), reports and settings.
- The phone view.

Re-record it: start the app (`npm run dev`, fresh `npm run seed`), then run
`node scripts/demo-video/record.mjs --out docs/demo`. This needs Playwright (`npm run e2e` setup); ffmpeg is
optional and turns the recording into one MP4.
