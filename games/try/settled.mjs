// Collisions between two branches that somebody has decided, only so that everything can be tried together.
// The branches themselves should agree: then a line here is never used again and can go.
// The name comes from the exact text of both sides, or with `any-` from the second side only, for when it
// doesn't matter what the first one says (join.mjs --settle shows both names). `keep` is 'both', 'first' (what
// was joined before) or 'second', and `text` is anything else. `between` goes between both: git leaves the lines
// out that both sides end with, like a closing brace.

// Choosing (#99) and the live path (#101), both in games/screen/. Four are only lines beside each other. The
// last one is a real choice: both brought a sound switch of their own. Here both stay, so a live game has two.
export const SETTLED = {}
