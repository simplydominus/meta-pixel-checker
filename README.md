# Meta pixel checker

**Events Manager can say "No errors at this time" while your pixel counts one sale twice.**

This free AI skill checks your pixel, your Conversions API, your store and your ads, then hands you one page with each problem, why it costs you and how to fix it, worst first. Install it in Claude Code, Codex, Grok Build, Gemini CLI or Antigravity and say **"check my Meta pixel"**.

It only reads. It never changes your pixel, your ads or a single setting.

![The report: a verdict, a tile per area, and a to-do list ranked by what costs you most](docs/report-example.png)
*An example report, on made-up data.*

## Why it matters
If Ads Manager didn't pick it up, Meta cannot act based on it. And if it picked a sale up twice, Meta acts on a sale that never happened.

- Sales counted twice make your ROAS look better than it is, so you scale ads that lose money.
- A lot of sales that actually happen don't get reported back. Good ads look bad, and you turn off winners.
- An ad set on an old pixel learns from the wrong sales. Its budget chases the wrong people.
- Purchase match quality under 9 means fewer sales credited to your ads, and Meta learns from less.

By hand, that's 13 Events Manager pages, then every active ad set and ad, then a walk through your store. This reads them in one run.

## What you get
One page, `report.html`, that opens in your browser:

1. **The verdict.** "11 things to fix" or "All clear", with how many checks passed.
2. **Where things stand.** One tile per area (ads, store walk, Conversions API, pixel settings, events, websites): red, amber, green, or grey when it couldn't be read.
3. **Your to-do list, most expensive first.** Each item says what was found, why it matters and what to do, with the click path where there is one, like *Events Manager > Settings > Conversions API*. Tick them off as you go; the page remembers.
4. **What to check by hand.** Anything the run couldn't read, with where to look.
5. **Every check, by area.** Areas with a problem open; clean ones stay folded.

Your AI then walks you through it in plain words, worst problem first. A `report.json` with the same results sits beside it, for your AI or your own tools.

## What it checks
Every line in the report is marked **fail** (broken or below the mark), **warn** (worth a look), **pass**, **not read** or **info** (a figure for you), with what was found and the fix.

- **Meta's side:** last event received; first-party cookies; Automatic website matching with all eight
  options; Core setup; Track events without code; the five shopping events over 7 days; match quality
  (Purchase under 9 warns, under 6 fails); event ids on browser and server copies; Events Manager
  diagnostics; other pixels on your ad account firing on your store; your pixel firing on other websites.
- **Conversions API:** server events arriving; each shopping event sent from the server; the share of
  browser events matched by a server copy; server purchases far above browser purchases (a sign of a
  double send); two server connections.
- **Your store:** a robot browser walks home, a collection, a product, add to cart and checkout (cart
  steps on Shopify stores), records every call to Meta's pixel and blocks it, so no pixel event reaches
  Meta from the browser (Meta still sees its pixel script being loaded). It checks each page sends its event once, with value, currency and product ids, that
  the pixel is installed once, and that no second pixel runs on the store.
- **Your ads:** every active conversion ad set optimises on your pixel and Purchase; every active ad
  reports to your pixel.

The marks live in `meta-pixel-checker/rules.json`; change any number to your own standard.

## Install
Tested so far in Claude Code. Cursor is installed by hand (see the table below).

You need [Node.js](https://nodejs.org) 18 or newer.
```
git clone https://github.com/simplydominus/meta-pixel-checker
cd meta-pixel-checker
node install.mjs
```
(Or download the ZIP from GitHub, unzip it, and run `node install.mjs` in that folder.) The installer
copies the skill into the skills folder of each AI it finds (the table below) and says where. To update, download again and
run it again.

The store walk uses a robot browser, installed once on your computer (about 760 MB on Windows):
```
npm install --prefix ~/.meta-pixel-checker playwright
npx --prefix ~/.meta-pixel-checker playwright install chromium
```
Your AI runs these the first time if they are missing.

## Use
Say **"check my Meta pixel"** to your AI. It asks for your pixel id, ad account id, store address and
one product page, then reads Meta in the first way it can:
1. **A Meta ads connector** in your AI (Claude has one).
2. **A browser where you are signed in to Meta**: the AI reads Events Manager and Ads Manager pages. It
   reads only; it never clicks a setting.
3. **A read key** you set once as `META_ADS_READ_TOKEN` (below).

### Make a read key
1. In Meta Business Settings, open **Users > System users** and add one (Employee role) just for this
   key ([Meta's help](https://www.facebook.com/business/help/503306463479099)). Give it your ad account
   and your pixel (dataset).
2. **Generate new token**, pick your app (a Meta app connected to your business portfolio), tick **ads_read** only, and copy the key.
3. Save it as the environment variable `META_ADS_READ_TOKEN` on your computer. The checker reads it
   from there, never prints or saves it, and only ever sends GET (read) requests.

Keep this system user for the read key only: Meta gives permissions to the system user, not to one key,
so a key made later for the same user with a write permission turns this key into a write key too.

## Where it installs
| AI | Folder the installer writes | Source |
|---|---|---|
| Claude Code | `~/.claude/skills/` | [Claude Code docs](https://code.claude.com/docs/en/skills) |
| Codex | `~/.agents/skills/` | [Codex docs](https://developers.openai.com/codex/skills) |
| Grok Build | reads `~/.claude/skills/` and `~/.agents/skills/` | [Grok docs](https://docs.grok.com/build/agents-window/skills.md) |
| Gemini CLI | `~/.agents/skills/` | [Gemini CLI docs](https://geminicli.com/docs/cli/skills/) |
| Antigravity | `~/.gemini/config/skills/` | [Antigravity docs](https://antigravity.google/docs/customization-discovery) |
| Cursor | not written by the installer: copy the folder into `~/.cursor/skills/` by hand (Cursor's own page could not be read to confirm it) | |

For one project only, copy the `meta-pixel-checker` folder into that project's `.claude/skills/` (Claude
Code) or `.agents/skills/` (the others).

## Good to know
- The store walk is one visit. Your store's server may send Meta a few events for it (a page view, an
  add to cart); browser calls are blocked.
- A store with a bot check stops the walk ("blocked"); the Meta checks still run. The checker never
  tries to get past a bot check.
- Your own AI sees what the checker reads, as with any task. Nothing else leaves your computer except
  the reads from Meta and the visit to your store.
- Purchases are checked from Meta's side; the robot never buys.

## Tests
`npm test` runs the checks on made-up data and local test pages; `node test/leak-check.mjs` checks
the repo for real ids and keys.

Made by Panagis Karydas at [SimplyDominus](https://simplydominus.com/). MIT licence.
