// Each player's card is a list of frames, each a list of pins knocked down on that roll.
export function frameDone(rolls, last) {
  if (rolls.length < 1) return false
  if (!last) return rolls[0] === 10 || rolls.length === 2
  return rolls.length === 3 || (rolls.length === 2 && rolls[0] + rolls[1] < 10)
}

export function nextRack(rolls, last) {
  return rolls.length === 1 && rolls[0] === 10
    || last && rolls.length === 2 && (rolls[0] !== 10 && rolls[0] + rolls[1] === 10 || rolls[1] === 10)
}

// A bonus is scored once its rolls exist. Blank totals stay blank on the card until then.
export function totals(card, frames) {
  const rolls = card.flat()
  let first = 0
  let total = 0
  return card.map((row, i) => {
    const strike = row[0] === 10
    const spare = !strike && row[0] + row[1] === 10
    const own = row.reduce((sum, pins) => sum + pins, 0)
    const bonus = i + 1 === frames ? 0 : strike ? 2 : spare ? 1 : 0
    first += row.length
    if (!frameDone(row, i + 1 === frames) || first + bonus > rolls.length) return null
    total += own + rolls.slice(first, first + bonus).reduce((sum, pins) => sum + pins, 0)
    return total
  })
}

export function scoreOf(card, frames) {
  return totals(card, frames).findLast(total => total !== null) ?? 0
}

// A strike's second bonus roll uses the pins left by the first, unless that was a strike too.
export function marks(rolls) {
  return rolls.map((pins, i) => {
    if (pins === 10 && (i === 0 || rolls[i - 1] === 10 || i === 2 && rolls[0] !== 10 && rolls[0] + rolls[1] === 10)) return 'X'
    if (i === 1 && rolls[0] !== 10 && rolls[0] + pins === 10
      || i === 2 && rolls[0] === 10 && rolls[1] !== 10 && rolls[1] + pins === 10) return '/'
    return pins || '–'
  })
}
