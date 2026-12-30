import { SIGN } from './moves.mjs'

export const HOME_ONLY = 'Your picture isn’t on the TV because Tailscale is on. Turn it off at home.'
const INPUT_ERRORS = new Set([
  'old-round', 'old-number', 'not-live', 'slow-down', 'not-connected', 'replaced', 'player-removed', 'not-joined', 'room-closed',
])

export const WORDS = {
  [SIGN.good]: ['I see you!', ''],
  [SIGN.back]: ['Step back', 'You’re too near'],
  [SIGN.nearer]: ['Come nearer', 'You’re very small in the picture'],
  [SIGN.middle]: ['To the middle', ''],
  [SIGN.nobody]: ['I can’t see you', 'Is the phone looking into the room?'],
  [SIGN.dark]: ['Too dark', 'Turn on a light'],
  [SIGN.feet]: ['Step back', 'I can’t see your feet'],
  [SIGN.head]: ['Step back', 'I can’t see your head'],
  [SIGN.turned]: ['Turn to face the phone', ''],
}

// Both layers cover the same rectangle. Only the video element ever draws the picture.
export function createOutline(canvas) {
  const ink = canvas.getContext('2d')
  const links = [[1, 2], [1, 3], [3, 5], [2, 4], [4, 6], [1, 7], [2, 8], [7, 8], [7, 9], [9, 11], [8, 10], [10, 12]]
  let drawn = false
  function clear() {
    if (drawn) ink.clearRect(0, 0, canvas.width, canvas.height)
    drawn = false
  }
  function draw(points, wide, second) {
    clear()
    if (!points && !second) return
    const width = Math.round(256 * Math.min(1, wide / 100))
    const height = Math.round(256 * Math.min(1, 100 / wide))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    if (points) drawBody(points, width, height)
    if (second) drawBody(second, width, height)
    drawn = true
  }
  function drawBody(points, width, height) {
    const x = i => points[2 * i] * width / 100
    const y = i => points[2 * i + 1] * height / 100
    const seen = i => points[2 * i] >= 0
    const short = Math.min(width, height)
    ink.strokeStyle = '#73ffd1'
    ink.lineWidth = short * 0.009
    ink.lineCap = 'round'
    ink.beginPath()
    for (const [a, b] of links) {
      if (!seen(a) || !seen(b)) continue
      ink.moveTo(x(a), y(a))
      ink.lineTo(x(b), y(b))
    }
    if (seen(0)) {
      const radius = seen(1) && seen(2) ? Math.hypot(x(1) - x(2), y(1) - y(2)) * 0.36 : short * 0.025
      ink.moveTo(x(0) + radius, y(0))
      ink.arc(x(0), y(0), radius, 0, Math.PI * 2)
    }
    ink.stroke()
    ink.fillStyle = '#f5fafc'
    ink.beginPath()
    for (let i = 1; i < 13; i++) {
      if (!seen(i)) continue
      const radius = short * 0.006
      ink.moveTo(x(i) + radius, y(i))
      ink.arc(x(i), y(i), radius, 0, Math.PI * 2)
    }
    ink.fill()
  }
  return { draw, clear }
}

const SLOW_MS = 180
const SLOW_FOR_MS = 3_000

export function createLine() {
  let slowAt = null
  let lastReply = null
  let unanswered = 0
  return {
    answer(at, reply, status) {
      if (status === 0) unanswered++
      else {
        unanswered = 0
        lastReply = reply
        if (reply > SLOW_MS) slowAt ??= at
        else slowAt = null
      }
    },
    reply: () => lastReply,
    slow(at, reply = lastReply) {
      return unanswered >= 2 || (slowAt !== null && reply > SLOW_MS && at - slowAt >= SLOW_FOR_MS)
    },
  }
}

// Bucket the numbers as they come, so an evening of play takes the same space as one run.
function readings(limit) {
  const bins = new Uint32Array(limit + 1)
  let count = 0
  return {
    add(value) {
      if (!Number.isFinite(value)) return
      bins[Math.max(0, Math.min(limit, Math.round(value)))]++
      count++
    },
    part(fraction) {
      if (!count) return '—'
      let left = Math.ceil(count * fraction)
      return bins.findIndex(n => (left -= n) <= 0)
    },
  }
}

function deviceOf(agent, touch) {
  const device = /iPad/.test(agent) || (/Macintosh/.test(agent) && touch > 1) ? 'iPad'
    : /iPhone|iPod/.test(agent) ? 'iPhone' : /Android/.test(agent) ? 'Android'
      : /Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : 'Other'
  const browser = /Edg/.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox'
    : /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : 'Other'
  return device + ' / ' + browser
}

export function createReport() {
  let title = 'Pier Run'
  let maxPoses = 2
  const model = readings(1_000)
  const light = readings(255)
  const replies = readings(5_000)
  const gaps = readings(5_000)
  const ages = readings(1_000)
  const bodies = [0, 0, 0, 0]
  const thrown = new Map()
  const signs = new Map()
  let looks = 0
  let lastLook = null
  let zeroAt = null
  let longestZero = 0
  let gap250 = 0
  let gap500 = 0
  let gapMax = 0
  let replyMax = 0
  let attempts = 0
  let stale = 0
  let accepted = 0
  let captured = 0
  let dropped = 0
  let asked = null
  let given = null
  let lookingAt = null
  let lookingFor = 0
  let signAt = null
  let sign = null
  let quietAt = null
  let quietFor = 0
  let givenUp = 0
  const refused = new Map()
  let pictureRefusal = null
  let smallSent = 0
  let smallTaken = 0
  let facing = ''
  let size = ''
  let chip = ''
  let orientation = ''
  const seconds = ms => (ms / 1_000).toFixed(1) + ' s'
  const quietSince = at => quietAt === null ? 0 : Math.max(0, at - quietAt - 1_200)

  const zeroFor = at => zeroAt === null ? 0 : Math.max(0, at - zeroAt)
  function endLook(at) {
    longestZero = Math.max(longestZero, zeroFor(Math.min(at, (lastLook ?? at) + 500)))
    lastLook = zeroAt = null
    if (lookingAt !== null) lookingFor += at - lookingAt
    lookingAt = null
    if (signAt !== null) signs.set(sign, (signs.get(sign) ?? 0) + at - signAt)
    signAt = null
  }
  function heard(at, expected) {
    quietFor += quietSince(at)
    quietAt = expected ? at : null
  }
  const givenBy = camera => camera?.settings?.frameRate ??
    (camera?.lastFrameAt > camera?.firstFrameAt ? 1000 * (camera.frames - 1) / (camera.lastFrameAt - camera.firstFrameAt) : null)
  const rate = number => Number.isFinite(number) ? number.toFixed(1) : '—'

  return {
    capture(camera) {
      if (!camera) return
      captured += camera.frames ?? 0
      dropped += camera.dropped ?? 0
      asked = camera.asked ?? asked
      given = givenBy(camera) ?? given
    },
    sent(age) { attempts++; ages.add(age) },
    stale() { stale++ },
    small(taken) {
      smallSent++
      if (taken) smallTaken++
    },
    game(name) { title = name },
    picture(lens, w, h) {
      facing = lens === 'wide' ? 'Wide' : ['environment', 'back'].includes(lens) ? 'Back' : 'Front'
      if (w && h) {
        size = w + ' × ' + h
        orientation = w > h ? 'Lying' : 'Upright'
      }
    },
    look(at, data, delegate) {
      looks++
      if (lastLook !== null) {
        const gap = at - lastLook
        gaps.add(gap)
        gapMax = Math.max(gap, gapMax)
        if (gap > 250) gap250++
        if (gap > 500) {
          gap500++
          longestZero = Math.max(longestZero, zeroFor(lastLook + 500)) // The same end as when the looks stop for good.
          zeroAt = null
        }
      }
      lastLook = at
      if (data.people === 0) zeroAt ??= at
      else if (zeroAt !== null) {
        longestZero = Math.max(longestZero, zeroFor(at))
        zeroAt = null
      }
      lookingAt ??= at
      maxPoses = Math.max(maxPoses, data.poses ?? 2)
      bodies[Math.min(3, data.people)]++
      model.add(data.model)
      light.add(data.brightness)
      for (const why of data.reasons) thrown.set(why, (thrown.get(why) ?? 0) + 1)
      chip = delegate ?? chip
      if (data.pose.sign === sign && signAt !== null) return
      if (signAt !== null) signs.set(sign, (signs.get(sign) ?? 0) + at - signAt)
      sign = data.pose.sign
      signAt = at
    },
    pictureRefused(reason) {
      pictureRefusal = reason
    },
    answer(ms, status, kind, error) {
      if (status === 0) givenUp++
      else {
        replies.add(ms)
        replyMax = Math.max(replyMax, ms)
        if (status >= 400) {
          const reason = kind + ' ' + (INPUT_ERRORS.has(error) ? error : 'HTTP ' + status)
          refused.set(reason, (refused.get(reason) ?? 0) + 1)
        }
      }
    },
    expect(at, expected) {
      if (expected && quietAt === null) quietAt = at
      else if (!expected && quietAt !== null) heard(at, false)
    },
    heard(at, expected) { accepted++; heard(at, expected) },
    endLook,
    text(at, agent, touch, camera) {
      const elapsed = lookingFor + (lookingAt === null ? 0 : at - lookingAt)
      const counts = bodies.slice(0, maxPoses + 1)
      const labels = counts.map((_, i) => i).join(' / ')
      const bodyShares = counts.map(n => looks ? Math.round(100 * n / looks) + '%' : '—')
      const reasons = [...thrown].map(([why, n]) => why + ' ' + n).join(', ')
      const signTimes = Object.keys(WORDS).map(code => {
        const [word, detail] = WORDS[code]
        const time = (signs.get(Number(code)) ?? 0) + (sign === Number(code) && signAt !== null ? at - signAt : 0)
        return (detail ? word + ' (' + detail + ')' : word) + ' ' + seconds(time)
      })
      return [
        title + ' camera report',
        'Device and browser: ' + deviceOf(agent, touch),
        'Camera: ' + (facing || '—'),
        'Picture size: ' + (size || '—'),
        'Picture: ' + (orientation || '—'),
        'Chip: ' + (chip || '—') + ' · Lite, up to ' + maxPoses + ' bodies',
        'Pictures a second (asked / given): ' + ((camera?.asked ?? asked) ?? '—') + ' / ' + rate(givenBy(camera) ?? given),
        'Camera frames / bitmap drops: ' + (captured + (camera?.frames ?? 0)) + ' / ' + (dropped + (camera?.dropped ?? 0)),
        'Looking for: ' + seconds(elapsed),
        'Looks a second: ' + (elapsed > 0 ? (looks * 1_000 / elapsed).toFixed(1) : '—'),
        'Look gaps (half / 95% / longest): ' + gaps.part(0.5) + ' / ' + gaps.part(0.95) + ' / ' + Math.round(gapMax) + ' ms',
        'Look gaps over 250 / 500 ms: ' + gap250 + ' / ' + gap500,
        'Model (half / 95%): ' + model.part(0.5) + ' / ' + model.part(0.95) + ' ms',
        'Looks with ' + labels + ' bodies: ' + bodyShares.join(' / '),
        'Raw body counts (' + labels + '): ' + counts.join(' / '),
        'Longest without a body: ' + Math.round(Math.max(longestZero, zeroFor(Math.min(at, (lastLook ?? at) + 500)))) + ' ms',
        'Bodies thrown away: ' + (reasons || 'None'),
        'Signs: ' + signTimes.join(', '),
        'Brightness (half / darkest tenth): ' + light.part(0.5) + ' / ' + light.part(0.1) + ' of 255',
        'Round trips (half / 95%): ' + replies.part(0.5) + ' / ' + replies.part(0.95) + ' ms',
        'Longest round trip: ' + Math.round(replyMax) + ' ms',
        'Poses sent / accepted / too old: ' + attempts + ' / ' + accepted + ' / ' + stale,
        'Pose age at send (half / 95%): ' + ages.part(0.5) + ' / ' + ages.part(0.95) + ' ms',
        'Given-up requests: ' + givenUp,
        'Refused requests: ' + ([...refused].map(([reason, n]) => reason + ' ' + n).join(', ') || 'None'),
        ...(pictureRefusal === 'home-only' ? ['Picture to the TV: home-only. ' + HOME_ONLY] : []),
        'Small pictures to the TV (sent / taken): ' + smallSent + ' / ' + smallTaken,
        'Seconds without a word: ' + seconds(quietFor + quietSince(at)),
      ].join('\n')
    },
  }
}
