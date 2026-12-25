// How many computer players a round gets. A copy of what games/rivals.mjs will say: it goes when that is there.

export function computerPlayers({ people, rivals, free, alone = 3, room = 4 }) {
  const wanted = people <= 1 ? alone : rivals === 'friends' ? room - people : 0
  return Math.max(0, Math.min(free, wanted))
}
