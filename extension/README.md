# Ledo extension

1. `npm install && npm run build`, then chrome://extensions → Developer mode → **Load unpacked** → pick `extension/dist`.
2. Click the Ledo toolbar icon to open the side panel. Sign in with the Ledo server URL and your team login.
3. The header switch turns Ledo mode on/off (off = no page reading, no API calls).

- **This page**: lead status, demo link, Copy message / Mark sent for the open business; or **Recreate website** if it isn't a lead yet.
- **Queue**: Instagram / Facebook demos ready that nobody has messaged yet (website leads are sent by the bot). Click a row to open that business. Filter by Instagram / Facebook. An Instagram DM or Messenger lead opens straight into their chat with the draft typed in: check it, press Send, and Ledo marks it sent.
- **Forms**: contact forms the bot can't send (captcha, repeated failures). Click one, then **Fill**, solve the captcha, press their Send, **Mark sent**.
- **Mine**: leads you recreated, with live build progress.

Checks (Playwright, from the repo root): `npx tsx extension/src/fill.check.ts`, `npx tsx extension/src/dm.check.ts`.

Spec and API contract: `../EXTENSION.md`. Icons: `npm run icons`.
