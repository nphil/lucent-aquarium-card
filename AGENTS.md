# Aquarium cards

Two Lovelace cards in one file (`dist/aquarium-light-card.js`), written in Lit 3 and TypeScript, installed through Home Assistant's Marketplace. What they do and every setting: `README.md`.

## Layout

| Where | What |
|---|---|
| `src/components/aquarium-light-card.ts` | Light card: colour, effects, schedule and lighting programs |
| `src/components/aquarium-equipment-card.ts` | Equipment card: water temperature, outlet tiles, leak sensors, "what happens by itself", settings sheets |
| `src/adapters/` | One adapter per light integration (`pawfly`, `fluvalble`), and the lighting programs |
| `src/lib/` | The rules and the words, without any screen; every file has a test in `test/` |
| `src/styles/tokens.ts` | The only place that maps the Home Assistant theme to sizes and colours |
| `dev/` | Test page with a pretend Home Assistant; its options are at the top of `dev/app.ts` |

## Work on it

`npm ci`, then `npx tsc --noEmit && bun test test/`. `npm run harness` serves the test page on port 4180. `dist/` is committed: run `npm run build` before every commit that changes `src/`.

## Rules

- The card shows and changes helpers and automations; Home Assistant does the work, so everything keeps running without the card open.
- Every number and sentence comes from `src/lib/`, where it can be tested. Components only draw.
- A command is shown at once, followed until the device confirms it, and taken back with the reason when it is refused (`OptimisticStore`: call `get` before `peek`, it clears what is confirmed).
- Closing water takes one tap; opening it takes a hold.
- Colours, font and corners come from the host's theme. Element names start with `aq-` or `aquarium-`: names shared with another card would stop one of them from loading.
- Times of day follow the person's profile (`src/lib/clock-text.ts`). The light card still writes 24-hour times.
- Look at every change at 320, 390 and about 1180 px, in a glass and a light theme, and press the controls with real clicks.

## Release

1. Raise `version` in `package.json`, `npm run build`, commit, push `main`.
2. Create the GitHub release `vX.Y.Z` with short notes and attach `dist/aquarium-light-card.js`: that file is what the Marketplace installs.
3. In Home Assistant: refresh the repository in the Marketplace, install the update, reload the page. No restart.
