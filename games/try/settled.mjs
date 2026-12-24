// Collisions between two branches that somebody has decided, only so that everything can be tried together.
// The branches themselves should agree: then a line here is never used again and can go.
// The name comes from the exact text of both sides, or with `any-` from the second side only, for when it
// doesn't matter what the first one says (join.mjs --settle shows both names). `keep` is 'both', 'first' (what
// was joined before) or 'second', and `text` is anything else. `between` goes between both: git leaves the lines
// out that both sides end with, like a closing brace.
export const SETTLED = {
  // Four icons in #102 are from before #96's final ones. It goes when #102 has the newest #96.
  'any-1b769a81cb37': { keep: 'first' },
  'any-a7f8b1eb763a': { keep: 'first' },
  'any-7e1f4431b146': { keep: 'first' },
  'any-191a3a93ac2d': { keep: 'first' },
  // #121 doesn't have #102's and main's new test Mac yet: both of their lines are needed.
  '6b4389cd5f15': {
    text: "      'games/look/icons/match.svg': `<svg ${version}/>`, 'games/look/colors.mjs': 'not part of the control page',\n      ['MacPairing/deploy/' + tvJob + '.plist']: 'the TV service', 'control/version': control,\n      'control/cli.mjs': `// ${version} ${control}\\n${games.map(name => `void process.env.${name}\\n`).join('')}` + cli(this.port)\n",
  },
}
