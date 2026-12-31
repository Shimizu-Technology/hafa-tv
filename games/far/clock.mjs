// What time it is where somebody is, as it stands on their tile on the TV: "6:40 AM", and with the day when that isn't
// the same one as at home: "Friday 6:40 AM". The house works it out and not the TV, whose browser is old and whose clock
// may be wrong.

const PARTS = { weekday: 'long', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }

function read(format, date) {
  const { weekday, year, month, day, hour, minute, dayPeriod } = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]))
  return { weekday, day: `${year}-${month}-${day}`, time: `${hour}:${minute} ${dayPeriod}` }
}

// createClock('Asia/Tokyo')(date) -> text. `home` is this computer's own zone unless a test says another.
export function createClock(zone, home) {
  const [there, here] = [zone, home].map(timeZone => new Intl.DateTimeFormat('en-US', { ...PARTS, timeZone }))
  return date => {
    const { weekday, day, time } = read(there, date)
    return day === read(here, date).day ? time : `${weekday} ${time}`
  }
}
