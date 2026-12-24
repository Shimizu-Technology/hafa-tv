// Collisions between two branches that somebody has decided, only so that everything can be tried together.
// The branches themselves should agree: then a line here is never used again and can go.
// The name comes from the exact text of both sides, or with `any-` from the second side only, for when it
// doesn't matter what the first one says (join.mjs --settle shows both names). `keep` is 'both', 'first' (what
// was joined before) or 'second', and `text` is anything else. `between` goes between both: git leaves the lines
// out that both sides end with, like a closing brace.
export const SETTLED = {
  // #121 doesn't have #102's and main's new test Mac yet: both of their lines are needed.
  '6b4389cd5f15': {
    text: "      'games/look/icons/match.svg': `<svg ${version}/>`, 'games/look/colors.mjs': 'not part of the control page',\n      ['MacPairing/deploy/' + tvJob + '.plist']: 'the TV service', 'control/version': control,\n      'control/cli.mjs': `// ${version} ${control}\\n${games.map(name => `void process.env.${name}\\n`).join('')}` + cli(this.port)\n",
  },
}
