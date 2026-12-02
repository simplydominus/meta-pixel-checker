# Meta pixel checker

This repo holds one skill: `meta-pixel-checker/`.

- To check a Meta pixel now, follow `meta-pixel-checker/SKILL.md`; run its scripts from
  `meta-pixel-checker/scripts/`.
- To install the skill for later, run `node install.mjs`.
- To change the code: `npm test` must pass and `node test/leak-check.mjs` must print 0. Tests use the
  made-up ids in `test/` only; never add a real pixel, ad account or store to the repo.

The skill only reads. Change no pixel, ad or setting, and send Meta GET requests only.
