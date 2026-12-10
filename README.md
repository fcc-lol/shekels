# Shekels

Drink counter for the Chanukah party, 2026. Add a person once, then tap plus or minus to keep their count. Several admins can use it at the same time and see each other's changes live.

Live at https://shekels.fcc.lol

## How it works

- `server.js` is an Express server with a SQLite file (`data.sqlite`) next to it. It serves the built app from `dist/` and three endpoints: `GET /api/state`, `GET /api/events` (live stream) and `POST /api/ops`. `GET /api/export.xlsx` downloads the list as an Excel file (written by `xlsx.js`, no dependencies).
- Every tap is sent as a numbered operation ("one more for this person"), not as a new total, so two admins tapping the same person both count.
- The server remembers the highest operation number it has applied for each device. A request that is sent again after a lost reply is ignored the second time.
- The app shows a tap straight away, keeps unsent taps in the tab's storage, and keeps sending until the server confirms them. The line under the name field says when changes are waiting.
- Updates arrive over a live stream, with regular polling as a fallback.
- Removing a person hides them; the row stays in the database, and every operation is written to the `log` table.

## Develop

```
npm install
npm run build && npm start   # app on http://localhost:3121
npm run dev                  # or: Vite dev server, with npm start running alongside
npm test                     # multi-admin sync checks against a temporary database
```

## Deploy

Push to `main`. A GitHub Action pushes to the fcc server, which installs, builds and restarts the app under pm2.

Design reference: the Shekels 2024 Figma file (coin tokens), recoloured in Chanukah blue, white and gelt gold. Chango and Jost stand in for Chercan and Futura PT.
