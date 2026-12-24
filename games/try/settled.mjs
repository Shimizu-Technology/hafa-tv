// Collisions between two branches that somebody has decided, only so that everything can be tried together.
// The branches themselves should agree: then a line here is never used again and can go.
// The name comes from the exact text of both sides (join.mjs --settle shows it). `keep` is 'both', 'first' (what
// was joined before) or 'second', and `text` is anything else. `between` goes between both: git leaves the lines
// out that both sides end with, like a closing brace.

// Choosing (#99) and the live path (#101), both in games/screen/. Four are only lines beside each other. The
// last one is a real choice: both brought a sound switch of their own. Here both stay, so a live game has two.
export const SETTLED = {
  '84504b19925a': { keep: 'both' },
  '47bfb14db9f6': { keep: 'both' },
  '16d29503458b': { keep: 'both', between: '    }\n\n' },
  'f43501d13942': { keep: 'second' },
  '5aef84ba0d32': { text: '    onSignal: queueTvSignal,\n    onLiveBehind: handleStreamDrop\n' },
  '73d52c208c4d': {
    text: `      // OK turns the sound of a new game off and on. Elsewhere it does nothing.
      if (isEnterKey(e) && !held && !e.repeat && root.HafaSound) root.HafaSound.press()
      if (isEnterKey(e)) {
`,
  },
}
