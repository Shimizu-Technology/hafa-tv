// The Vizio browser runs this file directly. No storage or TV controls. Only the opt-in trial can navigate.
(function () {
  'use strict'
  // Wrap the row so that no favorite is more than half of it away from Jellyfin.
  function move(i, key, count) {
    if (key === 37) return (i + count - 1) % count
    if (key === 39) return (i + 1) % count
    return i
  }
  // Chamorro greeting for the hour in Guam.
  function greet(hour) {
    return hour >= 4 && hour < 12 ? 'Buenas dias' : hour >= 12 && hour < 18 ? 'Buenas tatdes' : 'Buenas noches'
  }
  // Shared with the host through the CommonJS export below. The page keeps two photos at a time,
  // so this only bounds the list: 5,000 photos take about 11 hours at 8 seconds each.
  var MAX_PHOTOS = 5000
  function validCount(n) { return n >= 1 && n <= MAX_PHOTOS && n % 1 === 0 }
  // Shuffle indexes only. The page needs at most two full-size images.
  function shuffled(count) {
    var order = []
    for (var i = 0; i < count; i++) order.push(i)
    for (var j = 0; j < count - 1; j++) {
      var k = j + Math.floor(Math.random() * (count - j))
      var tmp = order[j]
      order[j] = order[k]
      order[k] = tmp
    }
    return order
  }
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December']
  // The home screen's theme. 'auto' follows the date in Guam: Christmas from December 1 to 26, New Year from
  // December 30 to January 2.
  var THEMES = ['auto', 'christmas', 'newyear', 'none']
  function themeOn(theme, now) {
    if (theme !== 'auto') return theme
    var day = new Date(now + 10 * 3600000)
    var month = day.getUTCMonth(), date = day.getUTCDate()
    if (month === 11 ? date >= 30 : month === 0 && date <= 2) return 'newyear'
    return month === 11 && date <= 26 ? 'christmas' : 'none'
  }
  // The midnight that belongs to this moment in Guam: the new year, and the milliseconds left until it starts.
  // Below zero, it has started. From February on that's the one behind, long gone.
  function toNewYear(now) {
    var guam = now + 10 * 3600000, day = new Date(guam)
    var year = day.getUTCFullYear() + (day.getUTCMonth() === 11 ? 1 : 0)
    return { year: year, left: Date.UTC(year, 0, 1) - guam }
  }
  // When a photo is from: '2019-06-14', '2019-06' or '1994', as exact as it is known. Gives year, month and day
  // as numbers (0 for what isn't known), or null for anything that is no date.
  function dateParts(text) {
    var found = typeof text === 'string' && /^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?$/.exec(text)
    if (!found) return null
    var year = Number(found[1]), month = Number(found[2] || 0), day = Number(found[3] || 0)
    if (year < 1900 || (found[2] && (month < 1 || month > 12))) return null
    if (found[3] && (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate())) return null
    return [year, month, day]
  }
  // The TV's own clock can be wrong, by minutes too, and can be set at any moment. The Mac says its time with every
  // answer, and from there on the time that has passed is counted here, not read off the TV's clock. An answer took
  // `trip`, and the Mac wrote it somewhere on the way, so what follows from it is wrong by half of that at most. The
  // one that was quickest counts, until another one can't be reconciled with it (the TV slept, or the Mac's clock was
  // set) or it's ten minutes old. Only what people read goes by this: how long photos may be shown is measured
  // by the page's own clocks alone.
  var heard = null, lastHeard = 0, told = 0
  function theTime() {
    if (!heard) return Date.now()
    var mono = monotonic()
    // That count stands still while a TV sleeps, and the next answer puts it right. Only a page that has given up on
    // the Mac (grid.cjs tries for three minutes) goes on by the TV's clock.
    return Math.round(heard.time + (mono - lastHeard <= 240000 && mono >= heard.mono ? mono - heard.mono : Date.now() - heard.wall))
  }
  // A better answer may take back a second or so. Then the clock waits for it, and never shows a minute twice.
  function clockNow() {
    var time = theTime()
    if (!(time < told && told - time <= 2000)) told = time
    return told
  }
  // True for an answer that changes what the time is.
  function hearClock(host, wall, trip) {
    var mono = monotonic()
    if (typeof host !== 'number' || !(host > 1.7e12 && host < 4e12) || !isFinite(wall) || !(trip >= 0 && trip <= 2000) || !isFinite(mono)) return false
    lastHeard = mono
    var time = host + trip / 2, off = heard ? Math.abs(time - heard.time - (mono - heard.mono)) : Infinity
    var wrong = !heard || off > (trip + heard.trip) / 2 + 50
    if (!wrong && trip > heard.trip && mono - heard.mono < 600000) return false
    heard = { time: time, mono: mono, wall: wall, trip: trip }
    if (wrong) told = 0 // The time before this can't have been right, so there is nothing to wait for.
    return true
  }
  function ago(n, unit) { return n + ' ' + unit + (n === 1 ? '' : 's') + ' ago' }
  // How long ago a photo was on, for Left on the remote. `ms` is null for one from before the TV service
  // started: then only the order is known.
  function playedAgo(ms, now) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return 'Earlier'
    var minutes = Math.floor(ms / 60000), hours = Math.floor(minutes / 60)
    if (minutes < 1) return 'Just now'
    if (minutes < 60) return minutes === 1 ? 'A minute ago' : ago(minutes, 'minute')
    var today = new Date(now + 10 * 3600000), then = new Date(now - ms + 10 * 3600000)
    var days = Math.floor(today.getTime() / 86400000) - Math.floor(then.getTime() / 86400000)
    if (hours < 3) return hours === 1 ? 'An hour ago' : ago(hours, 'hour')
    if (days < 1) return today.getUTCHours() >= 12 && then.getUTCHours() >= 4 && then.getUTCHours() < 12 ? 'This morning' : ago(hours, 'hour')
    return days === 1 ? 'Yesterday' : ago(days, 'day')
  }
  // The two lines on the TV: the date, and how long ago that is by today's date in Guam. Null for no date
  // and for one in the future.
  function takenLines(text, now) {
    var parts = dateParts(text), today = new Date(now + 10 * 3600000)
    if (!parts || isNaN(today.getTime())) return null
    var year = parts[0], month = parts[1], day = parts[2]
    var years = today.getUTCFullYear() - year
    if (!month) {
      return years < 0 ? null : [String(year), years === 0 ? 'This year' : years === 1 ? 'Last year' : ago(years, 'year')]
    }
    var months = years * 12 + today.getUTCMonth() + 1 - month
    if (!day) {
      return months < 0 ? null : [MONTHS[month - 1] + ' ' + year,
        months === 0 ? 'This month' : months === 1 ? 'Last month' : months < 12 ? ago(months, 'month') : ago(Math.floor(months / 12), 'year')]
    }
    var days = Math.round((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - Date.UTC(year, month - 1, day)) / 86400000)
    if (days < 0) return null
    var sameDay = months > 0 && months % 12 === 0 && today.getUTCDate() === day
    if (today.getUTCDate() < day) months--
    return [MONTHS[month - 1] + ' ' + day + ', ' + year,
      days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? ago(days, 'day') : months < 1 ? ago(Math.floor(days / 7), 'week') :
        months < 12 ? ago(months, 'month') : ago(Math.floor(months / 12), 'year') + (sameDay ? ' today' : '')]
  }
  // A string of lights along the top edge and a little slow snow. All of it is fixed markup.
  function christmas() {
    var colors = ['#ff5a4f', '#ffd45e', '#58d68d', '#8fd3ff']
    var wire = 'M0 3', bulbs = ['', ''], html = ''
    for (var i = 0; i < 10; i++) wire += 'q80 34 160 0'
    for (var j = 0; j < 30; j++) {
      var t = (j % 3 + 1) / 4, x = Math.floor(j / 3) * 160 + t * 160, y = 3 + 68 * t * (1 - t)
      bulbs[j % 2] += '<g transform="translate(' + x + ' ' + y + ')"><circle cy="10" r="13" fill="' + colors[j % 4] + '" opacity=".22"/>' +
        '<path d="M-3 0h6v4h-6z" fill="#1d3b30"/><path d="M0 19C-7 13-6 4 0 4S7 13 0 19z" fill="' + colors[j % 4] + '"/></g>'
    }
    html += '<svg class="lights" viewBox="0 0 1600 80"><path d="' + wire + '" fill="none" stroke="#1d3b30" stroke-width="2.5"/></svg>'
    html += '<svg class="lights glow" viewBox="0 0 1600 80">' + bulbs[0] + '</svg>'
    html += '<svg class="lights glow late" viewBox="0 0 1600 80">' + bulbs[1] + '</svg>'
    for (var k = 0; k < 20; k++) {
      var crystal = k % 4 === 0, seconds = 17 + k * 7 % 13
      var size = crystal ? 1.5 + k % 3 * 0.35 : 0.5 + k % 5 * 0.14
      html += '<div class="flake' + (crystal ? '' : ' dot') + '" style="left:' + (k * 37 % 100 + 0.5) + '%;width:' + size.toFixed(2) + 'vw;height:' + size.toFixed(2) +
        'vw;opacity:' + (0.5 + k % 4 * 0.1).toFixed(1) + ';animation-duration:' + seconds + 's;animation-delay:-' + k * 11 % seconds + 's">' +
        (crystal ? '<svg viewBox="-12 -12 24 24" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round">' + arms() + '</svg>' : '') + '</div>'
    }
    return html
  }
  // New Year: a gold garland with the year in its middle along the top edge, a little foil confetti that turns as it
  // falls, and slow fireworks. All of it is fixed markup.
  // The fireworks are high up and at the sides: never where the clock, the tiles, the message or the photo's date is.
  // One round has room for each in turn, so there are three at a time at most, and two more in the minute after
  // midnight ('more'), with more confetti. Those under a message ('under') wait until it's gone.
  // Each has: middle in % of the width and height, size in % of the width, the two colours, its kind (0 a round one,
  // 1 a palm, 2 a ring around a star), and whether it's under a message.
  function newYear(year) {
    var gold = '#ffc737', pale = '#ffe9a8', coral = '#ff8f7d', sage = '#7fe0a4', sky = '#8fd0ff'
    var usual = [[14, 23, 15, gold, pale, 0, 1], [88, 34, 14, gold, coral, 1], [8.5, 43, 10, sage, pale, 2], [73, 24, 13, coral, gold, 0],
      [33, 20, 10, sky, gold, 2, 1], [92.5, 54, 9, sky, pale, 0]]
    var more = [[80, 36, 17, gold, pale, 1], [24, 33, 13, sky, gold, 0, 1], [20, 45, 10, gold, coral, 2], [61, 20, 12, gold, sage, 0, 1], [93, 28, 11, coral, pale, 0]]
    // The fireworks come first: home.html counts them.
    return bursts(usual, 15) + garland(String(year || '')) + confetti(14, 0) + '<div class="more">' + bursts(more, 10) + confetti(18, 7) + '</div>'
  }
  var FOIL = ['#fff1c2', '#ffd45e', '#e9a92c', '#b97a14'] // From the light to the shade.
  // The strokes of each figure in a box of 20 by 30.
  var FIGURES = ['M10 3C4 3 3 9 3 15s1 12 7 12 7-6 7-12-1-12-7-12z', 'M4 8 11 3V27', 'M3 9C3 5 6 3 10 3s7 2 7 6C17 15 4 20 3 27H17', 'M4 4H16L9 13C14 12 17 15 17 20 17 25 14 27 10 27 6 27 4 26 3 23',
    'M13 27V3L3 20H17', 'M16 3H5L4 14C10 10 17 13 17 20 17 25 14 27 10 27 6 27 4 26 3 23', 'M15 3C6 6 3 13 3 20 3 25 6 27 10 27s7-3 7-7-3-7-7-7-7 3-7 7', 'M3 3H17C12 11 9 18 8 27',
    'M10 14C6 14 4 12 4 9S6 3 10 3s6 3 6 6-2 5-6 5-7 2-7 6 3 7 7 7 7-3 7-7-3-6-7-6z', 'M17 10C17 14 14 17 10 17S3 14 3 10 6 3 10 3s7 3 7 7C17 17 14 24 5 27']
  // Four hanging lengths of wire. Stars, discs and small warm lights take turns on them, and the figures of the year
  // hang in the middle, like foil balloons.
  function garland(year) {
    var wire = '', things = '', figures = '', lights = ['', ''], glints = ['', ''], sparkles = ['', '']
    for (var i = 0; i < 5; i++) wire += 'M' + i * 320 + ' 3q160 58 320 0'
    for (var j = 0; j < 40; j++) {
      var x = 20 + j * 40, t = x % 320 / 320, y = 3 + 116 * t * (1 - t)
      if (year && x > 690 && x < 910) continue
      if (j % 2) {
        lights[(j - 1) / 2 % 2] += '<g transform="translate(' + x + ' ' + y + ')"><circle cy="7" r="12" fill="#ffcf6b" opacity=".2"/><path d="M-2 0h4v3h-4z" fill="#5b4212"/><circle cy="7" r="4.6" fill="#ffe7a6"/></g>'
        continue
      }
      // Short ones where "Hafa TV" stands under them.
      var star = j % 4 === 0, drop = x > 1380 && x < 1560 ? 4 : 12 + j * 7 % 5 * (star ? 5 : 3), size = star ? 10 + j % 3 * 1.5 : 5 + j % 3
      things += '<g transform="translate(' + x + ' ' + y + ')"><path d="M0 0V' + drop + '" stroke="#b97a14" stroke-width="1"/><g transform="translate(0 ' + (drop + size * 0.9) + ') rotate(' + (j * 11 % 25 - 12) + ')">' +
        (star ? foilStar(size) : '<circle r="' + (size + 0.8) + '" fill="#6b4708" opacity=".5"/><circle r="' + size + '" fill="' + FOIL[2] + '"/><path d="M-' + size * 0.7 + ' ' + size * 0.7 + 'A' + size + ' ' + size + ' 0 0 1 ' + size * 0.7 + '-' + size * 0.7 + 'z" fill="' + FOIL[1] + '"/>') + '</g></g>'
      if (star) glints[j / 4 % 2] += glint(x - 3, y + drop + size * 0.5, size * 0.8)
    }
    for (var k = 0; k < year.length; k++) {
      // Figures of one tone each would be flat: a shade below, the body, and a line of light on it.
      var at = 800 + (k - (year.length - 1) / 2) * 52 - 17, figure = FIGURES[year.charAt(k)], line = '<path d="' + figure + '" stroke="'
      figures += '<path d="M' + (at + 17) + ' ' + 28 + 'v14" stroke="#b97a14" stroke-width="1"/><g transform="translate(' + at + ' ' + (40 + k % 2 * 5) + ') rotate(' + (k % 2 ? 4 : -4) + ' 17 25) scale(1.7)" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
        line + '#6b4708" stroke-width="7.4" opacity=".75"/>' + line + FOIL[2] + '" stroke-width="6.2"/><g transform="translate(-.5 -.6)">' + line + FOIL[1] + '" stroke-width="4.2"/></g><g transform="translate(-1.1 -1.2)">' + line + FOIL[0] + '" stroke-width="1.1"/></g></g>'
      sparkles[k % 2] += glint(at + (k % 2 ? 29 : 6), 48 + k * 9 % 14, 9)
    }
    // A message can reach over the year, and then the year makes room like the fireworks.
    var one = '<g class="under">'
    return '<svg class="garland" viewBox="0 0 1600 110"><path d="' + wire + '" fill="none" stroke="#3a2a08" stroke-width="3" opacity=".45"/><path d="' + wire + '" fill="none" stroke="#d9a02b" stroke-width="1.6"/>' + things + one + figures + '</g></svg>' +
      '<svg class="garland glow" viewBox="0 0 1600 110">' + lights[0] + '</svg><svg class="garland glow late" viewBox="0 0 1600 110">' + lights[1] + '</svg>' +
      '<svg class="garland shine" viewBox="0 0 1600 110">' + glints[0] + one + sparkles[0] + '</g></svg><svg class="garland shine late" viewBox="0 0 1600 110">' + glints[1] + one + sparkles[1] + '</g></svg>'
  }
  // Ten faces, light and dark in turn, as if it were folded.
  function foilStar(size) {
    var out = '', corners = []
    for (var i = 0; i < 10; i++) {
      var far = i % 2 ? size * 0.46 : size, turn = i * Math.PI / 5
      corners.push((Math.sin(turn) * far).toFixed(2) + ' ' + (-Math.cos(turn) * far).toFixed(2))
    }
    out += '<path d="M' + corners.join('L') + 'z" fill="none" stroke="#6b4708" stroke-width="1.8" stroke-linejoin="round" opacity=".5"/>'
    for (var j = 0; j < 10; j++) out += '<path d="M0 0L' + corners[j] + 'L' + corners[(j + 1) % 10] + 'z" fill="' + FOIL[j % 2 ? (j < 6 ? 2 : 1) : (j < 4 ? 1 : 0)] + '"/>'
    return out
  }
  function glint(x, y, size) {
    var thin = size * 0.12
    return '<path transform="translate(' + x + ' ' + y + ')" d="M0-' + size + 'L' + thin + '-' + thin + 'L' + size + ' 0L' + thin + ' ' + thin + 'L0 ' + size + 'L-' + thin + ' ' + thin + 'L-' + size + ' 0L-' + thin + '-' + thin + 'z" fill="#fffbe8"/>'
  }
  // Small pieces of foil: three in five gold, the others in the colours of the fireworks.
  function confetti(count, from) {
    var colors = ['#ffd45e', '#ff8f7d', '#f3b73a', '#fff1c2', '#7fe0a4', '#ffc737', '#8fd0ff'], html = ''
    for (var i = from; i < from + count; i++) {
      var seconds = 15 + i * 7 % 11, wide = 0.42 + i % 4 * 0.09, high = i % 3 ? wide * 1.7 : wide
      html += '<div class="bit' + (i % 2 ? ' other' : '') + '" style="left:' + (i * 41 % 100 + 0.5) + '%;width:' + wide.toFixed(2) + 'vw;height:' + high.toFixed(2) + 'vw;background:' + colors[i % 7] +
        ';animation-duration:' + seconds + 's;animation-delay:-' + i * 11 % seconds + 's"></div>'
    }
    return html
  }
  function bursts(list, seconds) {
    var html = ''
    for (var i = 0; i < list.length; i++) {
      var one = list[i], size = one[2], time = 'animation-duration:' + seconds + 's;animation-delay:' + (i * seconds / list.length).toFixed(2) + 's'
      html += '<div class="burst' + (one[6] ? ' under' : '') + '" style="left:' + one[0] + '%;top:' + one[1] + '%;width:' + size + 'vw;height:' + size +
        'vw;margin:-' + size / 2 + 'vw">' + '<svg class="rays" viewBox="-50 -50 100 100" stroke-linecap="round" style="' + time + ';background-image:radial-gradient(closest-side,' + one[3] + '4d,' + one[4] + '1f 45%,' + one[3] + '00 88%)">' + rays(one[3], one[4], one[5], i * 5) + '</svg>' +
        '<svg class="sparks" viewBox="-50 -50 100 100" style="' + time + '">' + sparks(one[3], one[4], one[5], i * 5) + '</svg></div>'
    }
    return html
  }
  // Where the light at the end of each ray is: its angle and how far out, and with a palm how far down it hangs.
  function tips(kind, turn) {
    var out = []
    if (kind === 1) for (var p = 0; p < 17; p++) out.push({ turn: p * 360 / 17 + turn, far: 35 - p * 7 % 4 * 2, hangs: 8 })
    else {
      for (var i = 0; i < 26; i++) out.push({ turn: i * 360 / 26 + turn, far: (kind === 2 ? 43 : 44 - i * 7 % 5 * 1.6), hangs: 0 })
      for (var j = 0; j < 13; j++) out.push({ turn: j * 360 / 13 + turn + 9, far: kind === 2 ? 21 : 28 - j * 5 % 3 * 2, hangs: 0, second: true })
    }
    for (var k = 0; k < out.length; k++) {
      var angle = out[k].turn * Math.PI / 180
      out[k].x = Math.sin(angle) * out[k].far
      out[k].y = -Math.cos(angle) * out[k].far + out[k].hangs
    }
    return out
  }
  // Trails like those of comets: nothing at the middle, widest at the light. The faint dark edge carries them on a
  // bright sky, and a glow behind lights up a dark one.
  function rays(first, second, kind, turn) {
    var out = '', all = tips(kind, turn)
    for (var i = 0; i < all.length; i++) {
      var tip = all[i], color = tip.second ? second : first, d
      if (kind === 2 && !tip.second && i % 2) continue
      if (kind === 1) {
        // Up and out first, then down to where the light is.
        var cx = tip.x * 0.72, cy = (tip.y - tip.hangs) * 1.02 - 4
        d = 'M0 0Q' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + tip.x.toFixed(1) + ' ' + tip.y.toFixed(1)
        out += '<path d="' + d + '" fill="none" stroke="#04090d" stroke-width="2" opacity=".2"/><path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.4" stroke-dasharray=".1 2"/>' +
          '<path d="' + d + '" fill="none" stroke="' + second + '" stroke-width=".5" opacity=".9"/>'
      } else {
        var from = tip.far * (kind === 2 && !tip.second ? 0.8 : tip.second ? 0.2 : 0.42)
        d = 'M0-' + from.toFixed(1) + 'L-.85-' + (tip.far - 1).toFixed(1) + 'H.85z'
        out += '<path transform="rotate(' + tip.turn.toFixed(1) + ')" d="' + d + '" fill="' + color + '" stroke="#04090d" stroke-opacity=".2" stroke-width=".5" opacity=".85"/>'
      }
    }
    return out
  }
  // A spark is a small light with a glow around it that gets fainter outwards.
  function sparks(first, second, kind, turn) {
    var out = '', all = tips(kind, turn)
    for (var i = 0; i < all.length; i++) {
      var small = all[i].second ? 0.75 : 1, at = '<circle r="', color = '" fill="' + (all[i].second ? second : first)
      out += '<g transform="translate(' + all[i].x.toFixed(1) + ' ' + all[i].y.toFixed(1) + ') scale(' + small + ')">' + at + '3.4' + color + '" opacity=".12"/>' + at + '2.2' + color + '" opacity=".24"/>' +
        at + '1.3' + color + '"/>' + at + '.65" fill="#fff"/></g>'
    }
    return out
  }
  function arms() {
    var out = ''
    for (var a = 0; a < 360; a += 60) out += '<path d="M0 0V-10M-3-8.5 0-5.5 3-8.5" transform="rotate(' + a + ')"/>'
    return out
  }
  function photoCount(root) {
    var n = Number(root && root.getAttribute && root.getAttribute('data-photos'))
    return validCount(n) ? n : 0
  }
  if (typeof module !== 'undefined') {
    module.exports = move
    move.greet = greet
    move.photoCount = photoCount
    move.MAX_PHOTOS = MAX_PHOTOS
    move.THEMES = THEMES
    move.themeOn = themeOn
    move.christmas = christmas
    move.newYear = newYear
    move.toNewYear = toNewYear
    move.dateParts = dateParts
    move.takenLines = takenLines
    move.playedAgo = playedAgo
    return
  }
  // Keep the decoded image itself. A second CSS URL fetch could repeat a
  // no-store request at the instant the viewer should see the next frame.
  var PHOTO_TIMING = { rotate: 8000, fade: 1200 }
  var LEASE_CHECK = 250
  var BACK_FADE = 250 // Somebody pressed a key and waits.
  var BACK_REST = 1500 // Then the next photo of the show loads, unless another key comes first.
  var REST_AFTER = 10000
  var KEY_PAUSE = 1000 // A held key repeats sooner than this, also the first time.
  var FORBIDDEN_MESSAGE_CHARS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
  // Text from the household that may be shown: something to read, not too long, and no hidden characters.
  function readable(text, most) {
    return typeof text === 'string' && /\S/.test(text) && !FORBIDDEN_MESSAGE_CHARS.test(text) && codePointLength(text) <= most
  }
  function codePointLength(text) {
    var count = 0
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        var low = text.charCodeAt(i + 1)
        if (low >= 0xdc00 && low <= 0xdfff) i++
      }
      count++
    }
    return count
  }
  // Copy the center crop into a small canvas once. A portrait and its
  // soft background then share the same request, decode and fade.
  function layer(image) { return image.portrait || image }
  function frame(image, host) {
    if (!(image.naturalHeight > image.naturalWidth)) return
    var portrait = document.createElement('div')
    portrait.className = 'portrait'
    var canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    var context = canvas.getContext && canvas.getContext('2d')
    if (context) {
      var width = image.naturalWidth, height = width * canvas.height / canvas.width
      // Blurred here, once. A CSS filter would be worked out again on every
      // frame while the theme's snow moves over it.
      context.filter = 'blur(12px)'
      context.drawImage(image, 0, (image.naturalHeight - height) / 2, width, height, 0, 0, canvas.width, canvas.height)
      portrait.appendChild(canvas)
    }
    host.replaceChild(portrait, image)
    portrait.appendChild(image)
    image.portrait = portrait
  }
  function monotonic() {
    return typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
      ? performance.now() : Date.now()
  }
  function leaseValid(spec, nowMono, nowWall, prevMono, prevWall) {
    if (!spec || typeof spec !== 'object') return false
    if (typeof spec.monoFrom !== 'number' || typeof spec.monoUntil !== 'number' ||
        typeof spec.wallFrom !== 'number' || typeof spec.wallUntil !== 'number') return false
    if (!isFinite(spec.monoFrom) || !isFinite(spec.monoUntil) ||
        !isFinite(spec.wallFrom) || !isFinite(spec.wallUntil)) return false
    if (spec.monoUntil <= spec.monoFrom || spec.wallUntil <= spec.wallFrom) return false
    if (!isFinite(nowMono) || !isFinite(nowWall)) return false
    if (nowMono < spec.monoFrom || nowMono >= spec.monoUntil) return false
    if (nowWall < spec.wallFrom || nowWall >= spec.wallUntil) return false
    if (prevMono !== undefined && nowMono < prevMono) return false
    if (prevWall !== undefined && nowWall < prevWall) return false
    return true
  }
  function backdrop() {
    var root = document.querySelector && document.querySelector('main')
    var host = document.getElementById('backdrop')
    if (!host || typeof Image === 'undefined') return
    var messageEl = document.getElementById('message')
    var publishedMode = !!(root && root.getAttribute && root.getAttribute('data-published-photos') === 'true')
    var rotate = PHOTO_TIMING.rotate
    if (window.hafaPhotoTiming && typeof window.hafaPhotoTiming.rotate === 'number' &&
        window.hafaPhotoTiming.rotate > 0 && isFinite(window.hafaPhotoTiming.rotate)) {
      rotate = window.hafaPhotoTiming.rotate
    }
    var count = publishedMode ? 0 : photoCount(root), key = null, lease = null, lastMono = 0, lastWall = 0, order, index = 0, stopped = false
    var front = null, next = null, retiring = null, ready = false, shownAt = null
    var rotation = null, deadline, retry, cleanup, leaseTimer = null
    // While the page reconnects it keeps the photos it already has, for this long at most.
    var keepFor = 0, held = false
    // The photo that stays under "Opening Netflix…", after everything else here has stopped.
    var still = null, frozen = false
    var msgLease = null, msgLastMono = 0, msgLastWall = 0, msgTimer = null
    var resting = false, restTimer = null, choosing = false
    var wakingKey = null, wakingHeld = false, wakingClick = false, wakingTimer = null
    // "Show on the TV now": the request being shown, the last one started (never twice), and whether
    // a photo loaded ahead was dropped for it, so the host keeps that one in the round.
    var showTicket = null, lastTicket = null, aheadDropped = false, dropping = null
    // When the photo on screen is from. Two places take turns, so one date fades out while the next fades in.
    var datesEl = document.getElementById('taken'), dates = {}, dateSlot = 0, dateText = ''
    // Left and Right while only the photo is there. The host picks the photo. `kept` is the one that just left
    // the screen, out of the page's tree, so the browser needs only its file and not the decoded picture.
    // `asking` is the step whose answer isn't here yet (-1 or 1), and `wanted` has those still to come.
    var kept = null, askStep = null, asking = 0, wanted = [], lost = null, waits = false
    var stepKey = null, stepDown = false, stepAt = 0
    var backEl = document.getElementById('back'), restEl = document.getElementById('rest')
    // Without a key for a while the tiles, clock and shading fade off the photo (.resting in home.html).
    // Only opacity changes, so focus and what a screen reader finds stay where they are.
    // Photos and the end of the session pass through here, so a fault in the fade must never reach them.
    function awake() {
      var faded = resting
      resting = false
      try {
        clearTimeout(restTimer)
        if (faded) root.className = ''
        if (root && front && !choosing) restTimer = setTimeout(rest, REST_AFTER)
      } catch (_) {}
      // The first photo and the last one both come through here. Midnight is only for photos.
      try {
        if (photoOn !== !!front) {
          photoOn = !!front
          tick()
        }
      } catch (_) {}
    }
    function rest() {
      try {
        if (choosing || !visible() || !front) return
        root.className = 'resting'
        resting = true
      } catch (_) {}
    }
    // Says when the photo in front is from, or nothing, in `ms` like the photo itself. Decoration only.
    function sayDate(ms) {
      try {
        var lines = front && front._taken ? takenLines(front._taken, clockNow()) : null
        var text = lines ? lines.join('\n') : ''
        if (!front) hideOldDate()
        if (!datesEl || text === dateText) return
        hideOldDate() // Its place is needed now.
        var before = datesEl.children[dateSlot], after = datesEl.children[1 - dateSlot]
        dateText = text
        dateSlot = 1 - dateSlot
        before.style.transitionDuration = after.style.transitionDuration = ms + 'ms'
        before.className = ''
        if (lines) {
          after.style.visibility = ''
          after.children[0].textContent = lines[0]
          after.children[1].textContent = lines[1]
        }
        after.className = lines ? 'on' : ''
      } catch (_) {}
    }
    // How long ago the photo in front was on, if it was called back.
    function sayBack() {
      try {
        var back = front && front._back
        if (back) {
          backEl.children[1].textContent = back.words
          backEl.className = back.older ? '' : 'first'
        }
        restEl.className = back ? 'back' : ''
      } catch (_) {}
    }
    function more() {
      if (!wanted.length || asking || !askStep) return
      if (held || frozen || !front || !visible()) { wanted = []; return }
      // One after the other: a photo is there before the next step is taken.
      if ((next && next._back) || (retiring && front._back)) return
      asking = wanted.shift()
      clearTimeout(rotation)
      rotation = null
      askStep(asking < 0 ? 'back' : 'forward')
    }
    // The answer to a step is here, and with it a photo, or not.
    function answered(step) {
      if (stopped) return
      if (!(next && next._show)) {
        if (step < 0 && resting && !(front && front._back)) {
          // Nothing was on before this one, so the key does what it always did.
          wanted = []
          window.hafaBackdrop.wake(stepKey)
          if (!stepDown) window.hafaBackdrop.release(stepKey)
        }
        if (front && rotation === null) scheduleRotation(key)
        preload()
      }
      more()
    }
    // The other place may still be fading, and a fade under way can't be cut short by its duration.
    function hideOldDate() {
      try {
        var old = datesEl.children[1 - dateSlot]
        old.style.visibility = 'hidden'
        old.children[0].textContent = old.children[1].textContent = ''
      } catch (_) {}
    }
    function fadeTime() {
      return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : PHOTO_TIMING.fade
    }
    function letGo() { wakingHeld = wakingClick = false }
    function endedBody() {
      return /(^| )ended( |$)/.test(document.body && document.body.className || '')
    }
    function discard(image) {
      if (!image) return
      image.onload = image.onerror = null
      image.removeAttribute('src')
      var node = layer(image)
      if (node.parentNode === host) host.removeChild(node)
      image.portrait = null
    }
    // The photo that fades out goes for good, and whatever is left of its date with it.
    function dropRetiring() {
      if (!retiring) return
      discard(kept)
      kept = null
      if (publishedMode && !stopped && !frozen) {
        var node = layer(retiring)
        if (node.parentNode === host) host.removeChild(node)
        kept = retiring
      } else discard(retiring)
      retiring = null
      hideOldDate()
    }
    function reset() {
      clearTimeout(rotation)
      clearTimeout(deadline)
      clearTimeout(retry)
      clearTimeout(cleanup)
      clearTimeout(dropping)
      clearTimeout(leaseTimer)
      // The host may still ask for the photo that was called back, once photos are allowed again.
      if (front || next) lost = next && next._back ? next._name : front && front._back ? front._name : null
      discard(front)
      discard(next)
      dropRetiring()
      discard(kept)
      kept = null
      wanted = []
      front = next = rotation = key = lease = leaseTimer = shownAt = null
      lastMono = lastWall = 0
      ready = held = false
      showTicket = null
      aheadDropped = false
      sayDate(0)
      sayBack()
      awake() // Without a photo there is nothing to uncover.
    }
    // A new list, and the host says that the photo called back is in it too. It stays, and everything else goes.
    function resetBehind() {
      clearTimeout(deadline)
      clearTimeout(retry)
      clearTimeout(cleanup)
      clearTimeout(dropping)
      discard(next)
      dropRetiring()
      discard(kept)
      next = kept = showTicket = null
      ready = held = aheadDropped = false
    }
    function clearMessage() {
      clearTimeout(msgTimer)
      msgTimer = null
      msgLease = null
      msgLastMono = msgLastWall = 0
      if (messageEl) messageEl.textContent = ''
      makeRoom()
    }
    function clear() { reset() }
    function stop() { stopped = true; reset(); clearMessage() }
    // Stop loading and rotating. A second photo that is ready still gets its turn.
    function hold() {
      if (!front || document.hidden) return false
      var nowMono = monotonic(), nowWall = Date.now()
      var from = lease || { monoFrom: nowMono, monoUntil: nowMono, wallFrom: nowWall, wallUntil: nowWall }
      var longer = {
        monoFrom: from.monoFrom, monoUntil: from.monoUntil + keepFor,
        wallFrom: from.wallFrom, wallUntil: from.wallUntil + keepFor
      }
      if (!leaseValid(longer, nowMono, nowWall, lastMono, lastWall)) return false
      held = true
      lease = longer
      lastMono = nowMono
      lastWall = nowWall
      clearTimeout(retry)
      if (next && !ready) {
        clearTimeout(deadline)
        discard(next)
        next = null
      }
      return true
    }
    function checkLease() {
      if (!lease) return true
      var nowMono = monotonic(), nowWall = Date.now()
      if (!leaseValid(lease, nowMono, nowWall, lastMono, lastWall)) {
        if (keepFor && !held && hold()) return true
        clear()
        return false
      }
      lastMono = nowMono
      lastWall = nowWall
      return true
    }
    function checkMessageLease() {
      if (!msgLease) return true
      if (endedBody()) {
        stop()
        return false
      }
      if (stopped || document.hidden) {
        clearMessage()
        return false
      }
      var nowMono = monotonic(), nowWall = Date.now()
      if (!leaseValid(msgLease, nowMono, nowWall, msgLastMono, msgLastWall)) {
        clearMessage()
        return false
      }
      msgLastMono = nowMono
      msgLastWall = nowWall
      return true
    }
    function alive() {
      if (endedBody()) {
        stop()
        return false
      }
      if (stopped) return false
      if (key && !checkLease()) return false
      return !!key && count > 0
    }
    function visible() {
      return alive() && !document.hidden
    }
    function armLease() {
      clearTimeout(leaseTimer)
      leaseTimer = null
      if (stopped || !key || !lease) return
      if (!checkLease()) return
      var remaining = Math.min(lease.monoUntil - lastMono, lease.wallUntil - lastWall)
      if (remaining <= 0) { clear(); return }
      leaseTimer = setTimeout(function () {
        leaseTimer = null
        if (key && checkLease()) armLease()
        // Timers can pause with a sleeping TV while wall time moves on. A short
        // timer notices an expired lease soon after waking, without any event.
      }, Math.min(LEASE_CHECK, Math.max(1, remaining)))
    }
    function armMessageLease() {
      clearTimeout(msgTimer)
      msgTimer = null
      if (stopped || !msgLease) return
      if (!checkMessageLease()) return
      var remaining = Math.min(msgLease.monoUntil - msgLastMono, msgLease.wallUntil - msgLastWall)
      if (remaining <= 0) { clearMessage(); return }
      msgTimer = setTimeout(function () {
        msgTimer = null
        if (msgLease && checkMessageLease()) armMessageLease()
      }, Math.min(LEASE_CHECK, Math.max(1, remaining)))
    }
    // A photo somebody asked for stays its own time, then the show goes on.
    function scheduleRotation(expectedKey) {
      clearTimeout(rotation)
      rotation = null
      if (frozen || !front || (count <= 1 && !front._show) || shownAt === null) return
      var delay = Math.max(0, shownAt + (front._show || rotate) - monotonic())
      rotation = setTimeout(function () {
        rotation = null
        if (key !== expectedKey || !alive()) return
        show(expectedKey)
      }, delay)
    }
    function show(expectedKey) {
      if (frozen || !visible() || !ready || rotation !== null || (asking && !(next && next._show))) return
      if ((expectedKey && key !== expectedKey) || !next || next._key !== key) return
      var shownKey = key
      var fade = next._back ? Math.min(BACK_FADE, fadeTime()) : fadeTime()
      // Only a photo asked for comes in while another still fades out. That one goes at once.
      if (retiring) {
        clearTimeout(cleanup)
        dropRetiring()
      }
      retiring = front
      front = next
      next = null
      ready = false
      shownAt = monotonic()
      layer(front).style.transitionDuration = (retiring ? fade : 0) + 'ms'
      layer(front).className = front.portrait ? 'portrait on' : 'on'
      sayDate(retiring ? fade : 0)
      sayBack()
      if (!retiring) awake() // The first photo starts the countdown.
      if (count > 1 || front._show) scheduleRotation(shownKey)
      else if (!retiring) return
      if (!retiring) return preload()
      layer(retiring).style.transitionDuration = fade + 'ms'
      layer(retiring).className = retiring.portrait ? 'portrait' : ''
      cleanup = setTimeout(function () {
        dropRetiring()
        if (key !== shownKey || !alive()) return
        if (front && front._back) retry = setTimeout(preload, BACK_REST)
        else preload()
        more()
      }, fade)
    }
    // With `asked` ({ ticket, ms }) this loads the photo somebody asked for instead of the next one.
    function preload(asked) {
      if (frozen || !visible() || held || next || !count || (asking && !asked)) return
      if (!asked && (retiring || (front && count === 1 && !front._show))) return
      var imageKey = key
      var again = asked && asked.image
      var image = next = again || new Image()
      image._key = imageKey
      image._show = asked ? asked.ms : 0
      // The name the host knows this photo by. A number comes back later for another photo, so only an
      // answer to something sent after this photo was here counts for it.
      image._name = asked ? asked.ticket : null
      image._since = asked ? 0 : Infinity
      image._taken = asked ? dates[asked.ticket] : null
      image._back = asked && asked.back || null
      image.alt = ''
      image.decoding = 'async'
      function failed() {
        if (next !== image) return
        clearTimeout(deadline)
        next = null
        discard(image)
        if (key !== imageKey || !alive()) return
        // The photo asked for can't be had: the one on screen keeps its normal time, or goes now if it
        // was asked for too, because nobody asks for that one any more.
        if (asked) {
          showTicket = null
          aheadDropped = false
          if (front && front._show) front._show = 1
          if (front) scheduleRotation(imageKey)
          wanted = []
        }
        // Avoid a busy loop if every image fails.
        retry = setTimeout(function () {
          if (key !== imageKey || !alive()) return
          preload()
        }, 1000)
      }
      function decoded() {
        if (next !== image) return
        clearTimeout(deadline)
        image.onload = image.onerror = null
        // Looking at the lease can start keeping the photos, and that drops this one.
        if (key !== imageKey || !alive() || next !== image) {
          next = null
          discard(image)
          return
        }
        try { if (!image.portrait) frame(image, host) } catch (_) { return failed() }
        if (key !== imageKey || !alive() || next !== image) {
          next = null
          discard(image)
          return
        }
        ready = true
        show(imageKey)
      }
      image.onerror = failed
      image.onload = function () {
        if (next !== image) return
        if (key !== imageKey || !alive()) {
          clearTimeout(deadline)
          next = null
          discard(image)
          return
        }
        // The host has it as shown now, and the photo dropped for it is back in the round.
        if (asked) aheadDropped = false
        else image._since = monotonic()
        if (typeof image.decode !== 'function') return decoded()
        image.decode().then(decoded, failed)
      }
      deadline = setTimeout(failed, asked ? 8000 : 15000)
      if (again) {
        // Its file is here. The host has just said that it may be shown, and counts it as shown.
        aheadDropped = false
        if (layer(image).parentNode !== host) {
          layer(image).className = image.portrait ? 'portrait' : ''
          host.appendChild(layer(image))
        }
        image.onload()
        return
      }
      if (asked) {
        image.src = '/photos/' + imageKey + '/show/' + asked.ticket + '/' + (aheadDropped ? 1 : 0)
      } else {
        // The number of the photo on screen stays its own for as long as it's there.
        if (publishedMode && count > 1 && front && front._name === String(order[index])) index = (index + 1) % count
        image._name = String(order[index])
        // This number stands for another photo from now on.
        if (kept && kept._name === image._name) {
          discard(kept)
          kept = null
        }
        image.src = '/photos/' + imageKey + '/' + order[index]
        index = (index + 1) % count
      }
      host.appendChild(image)
    }
    // A new request: drop the photo loaded ahead and load the one asked for, which comes in as soon
    // as it is there. One that can't be shown now is never shown later.
    function startShow(ticket, ms, back) {
      clearTimeout(rotation)
      clearTimeout(deadline)
      clearTimeout(retry)
      rotation = null
      if (next) {
        if (!next._show) aheadDropped = true
        discard(next)
        next = null
        ready = false
      }
      showTicket = ticket
      var image = null, has = back && back.have
      if (has && retiring && retiring._name === has) {
        // Still on its way out, so it turns round.
        clearTimeout(cleanup)
        image = retiring
        retiring = null
      } else if (has && kept && kept._name === has) {
        image = kept
        kept = null
      }
      preload({ ticket: ticket, ms: ms, image: image, back: back && {
        words: playedAgo(back.ago, clockNow()), older: back.older === true
      } })
      // Nothing loads (held, or no photos): the show goes on as it was.
      if (!next) {
        showTicket = null
        aheadDropped = false
        if (front) scheduleRotation(key)
        preload()
      }
    }
    // The host no longer asks for it (hidden, deleted or over): it leaves now.
    function endShow() {
      if (!showTicket && !(front && front._show)) return
      showTicket = null
      aheadDropped = false
      var ended = false
      if (next && next._show) {
        clearTimeout(deadline)
        discard(next)
        next = null
        ready = false
        ended = true
        if (front) scheduleRotation(key)
      }
      if (front && front._show) {
        clearTimeout(rotation)
        rotation = null
        // Taken back before its time, it may be hidden now. It doesn't wait long for the next photo.
        var early = monotonic() - shownAt < front._show
        front._show = 1
        ended = true
        if (ready) show(key)
        else {
          scheduleRotation(key)
          if (early && !front._back) dropSoon(front)
        }
      }
      if (ended && !next && !retiring) preload()
    }
    function dropSoon(image) {
      clearTimeout(dropping)
      dropping = setTimeout(function () {
        if (stopped || front !== image) return
        clearTimeout(rotation)
        rotation = null
        discard(image)
        front = shownAt = null
        sayDate(0)
        sayBack()
        awake()
        preload()
      }, 2000)
    }
    function dropStill() {
      discard(still)
      still = null
    }
    function onSuspend() {
      dropStill()
      if (publishedMode || lease) clear()
      if (publishedMode || msgLease) clearMessage()
    }
    function onResume() {
      if (document.hidden) {
        onSuspend()
        return
      }
      checkMessageLease()
      if (alive()) { show(); preload() }
    }
    if (document.addEventListener) {
      document.addEventListener('visibilitychange', onResume)
      document.addEventListener('freeze', onSuspend)
      document.addEventListener('resume', onResume)
    }
    if (window.addEventListener) {
      window.addEventListener('pagehide', onSuspend)
      window.addEventListener('pageshow', onResume)
      window.addEventListener('freeze', onSuspend)
      window.addEventListener('resume', onResume)
    }
    function takeShow(ticket, ms, back) {
      if (stopped || !publishedMode) return
      if (typeof ticket !== 'string' || !/^[0-9a-f]{32}$/.test(ticket) ||
          typeof ms !== 'number' || !isFinite(ms) || ms < 1000 || ms > 60000) {
        endShow()
        return
      }
      if (ticket === lastTicket && !(back && ticket === lost)) return
      lastTicket = ticket
      lost = null
      if (frozen || !visible() || held) return
      startShow(ticket, ms, back && typeof back === 'object' ? back : null)
    }
    window.hafaBackdrop = {
      readable: readable,
      // `stays` is the request the host still has for a photo called back, also with a new key.
      key: function (value, available, leaseSpec, stays) {
        if (stopped) return
        var isPublished = publishedMode || leaseSpec !== undefined
        if (!isPublished) {
          if (!/^[0-9a-f]{32}$/.test(value)) return
          // The first HTML response can precede the background folder scan.
          if (!count && validCount(available)) count = available
          if (!count || key === value) return
          reset()
          key = value
          order = shuffled(count)
          index = 0
          preload()
          return
        }
        var nowMono = monotonic(), nowWall = Date.now()
        if (!leaseValid(leaseSpec, nowMono, nowWall)) {
          if (key) checkLease()
          return
        }
        if (!/^[0-9a-f]{32}$/.test(value)) {
          clear()
          return
        }
        var nextCount = count
        if (available !== undefined) {
          if (available === 0) {
            count = 0
            clear()
            return
          }
          if (!validCount(available)) {
            clear()
            return
          }
          nextCount = available
        }
        if (!validCount(nextCount)) {
          count = 0
          clear()
          return
        }
        if (document.hidden) {
          clear()
          return
        }
        if (key) checkLease()
        if (key === value && count === nextCount) {
          var back = held
          held = false
          if (back || !lease || (leaseSpec.monoUntil >= lease.monoUntil && leaseSpec.wallUntil >= lease.wallUntil)) {
            lease = leaseSpec
            lastMono = nowMono
            lastWall = nowWall
          }
          armLease()
          if ((back || !front) && !next && !retiring) preload()
          return
        }
        var carried = !!stays && !!front && !!front._back && front._name === stays
        if (carried) resetBehind()
        else reset()
        count = nextCount
        key = value
        lease = leaseSpec
        lastMono = nowMono
        lastWall = nowWall
        order = shuffled(count)
        index = 0
        armLease()
        if (carried) scheduleRotation(key)
        // Otherwise the photo called back is what comes next, so nothing loads before it.
        if (!carried && stays) waits = true
        else preload()
      },
      clear: function () {
        if (stopped) return
        count = 0
        clear()
      },
      speed: function (seconds) {
        if (stopped || endedBody()) return
        if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 5 || seconds > 60 || seconds % 1 !== 0) return
        var nextRotate = seconds * 1000
        if (nextRotate === rotate) return
        rotate = nextRotate
        if (front && count > 1 && rotation !== null && shownAt !== null && alive()) {
          scheduleRotation(key)
        }
      },
      message: function (text, leaseSpec) {
        if (stopped || endedBody()) { stop(); return }
        if (!readable(text, 120)) {
          clearMessage()
          return
        }
        var nowMono = monotonic(), nowWall = Date.now()
        if (document.hidden || !leaseValid(leaseSpec, nowMono, nowWall)) {
          clearMessage()
          return
        }
        msgLease = leaseSpec
        msgLastMono = nowMono
        msgLastWall = nowWall
        if (messageEl && messageEl.textContent !== text) messageEl.textContent = text
        makeRoom()
        armMessageLease()
      },
      clearMessage: function () {
        if (stopped) return
        clearMessage()
      },
      // Each answered heartbeat says which photo somebody asked for, or none. A fault here must
      // never reach the photos, so anything odd only ends the request.
      // With `back` it is one called back with the remote, and `step` says that this answers a key.
      show: function (ticket, ms, back, step) {
        if (step) asking = 0
        takeShow(ticket, ms, back)
        if (step) answered(step)
        if (waits) {
          waits = false
          if (!next && !front) preload()
        }
      },
      // Left (-1) or Right (1) while only the photo is there. True means the key is used up. Held down it is one
      // step, also on a remote that never marks repeats.
      step: function (dir, key, repeat) {
        if (stopped || !publishedMode || !askStep || !resting || frozen || held || !front || !visible()) return false
        if (dir > 0 && !front._back && !(next && next._back) && !asking && !wanted.length) return false
        var at = monotonic(), same = repeat || (stepDown && stepKey === key && at - stepAt < KEY_PAUSE)
        stepKey = key
        stepDown = true
        stepAt = at
        if (!same) {
          if (wanted.length < 2) wanted.push(dir)
          more()
        }
        return true
      },
      // How a step reaches the host.
      steps: function (ask) { askStep = ask },
      // What only the page knows: the photo on the screen or fading in, by the name it was asked for with.
      front: function () { return front && front._name || 'none' },
      // Each answered heartbeat says when the photos here are from, by the name each was asked for with.
      dates: function (taken, sentAt) {
        if (stopped || !publishedMode) return
        dates = taken && typeof taken === 'object' && !Array.isArray(taken) ? taken : {}
        var here = [front, next]
        for (var i = 0; i < 2; i++) if (here[i] && sentAt >= here[i]._since) here[i]._taken = dates[here[i]._name]
        sayDate(fadeTime())
      },
      keep: function (ms) {
        if (!stopped && ms > 0 && isFinite(ms)) keepFor = ms
      },
      // The page lost its connection for good. Its photos stay, and the tiles with the line that says so.
      reconnect: function () {
        if (stopped) return false
        choosing = true
        asking = 0
        wanted = []
        awake()
        if (front && rotation === null) scheduleRotation(key)
        if (!alive() || !keepFor || (!held && !hold())) { stop(); return false }
        armLease()
        return true
      },
      // An app was chosen and the answer isn't here yet. The photo in front stays, and no other loads or comes.
      // Its lease goes on as before. There is no way back: such a page is done, whatever the answer is.
      freeze: function () {
        if (stopped || frozen) return
        frozen = true
        asking = 0
        wanted = []
        clearTimeout(rotation)
        clearTimeout(deadline)
        clearTimeout(retry)
        rotation = null
        ready = false
        discard(next)
        next = null
      },
      // The answer is here: the photo in front stays, and nothing loads, counts or fades any more.
      // It goes with the page, when the screen is taken away, or with `end`.
      still: function () {
        if (stopped) return false
        choosing = true
        var photo = alive() && !document.hidden ? front : null
        if (photo) {
          front = null
          still = photo
        }
        stop()
        return !!photo
      },
      // Any key starts the countdown again. True means this one only brings the tiles back. So do its
      // repeats, marked or not, until it is let go, another key comes or, without a keyup, it pauses.
      // Without a key this is a click. A browser can make one from the waking key, and that never chooses.
      wake: function (key, repeat) {
        var woke = resting
        if (key === undefined) {
          woke = woke || wakingClick
          wakingClick = false
        } else {
          woke = woke || key === wakingKey && (wakingHeld || !!repeat)
          wakingKey = woke ? key : null
          wakingHeld = wakingClick = woke
          clearTimeout(wakingTimer)
          if (woke) wakingTimer = setTimeout(letGo, KEY_PAUSE)
        }
        awake()
        return woke
      },
      // A key went up, or without one the page lost the keys. A click made from the key follows its keyup.
      release: function (key) {
        if (key === undefined || key === stepKey) stepDown = false
        if (key !== undefined && key !== wakingKey) return
        wakingKey = null
        wakingHeld = false
        wakingClick = key !== undefined
        clearTimeout(wakingTimer)
        wakingTimer = setTimeout(letGo, 100)
      },
      // A choice is under way. It ends with the page, so the tiles stay from here on.
      // Only a game that didn't open gives the page back, with `false`.
      hold: function (on) {
        choosing = on !== false
        awake()
      },
      end: function () { dropStill(); stop() }
    }
  }

  var tiles = document.querySelectorAll('nav button')
  var gamesBtn = document.getElementById('games')
  var status = document.getElementById('status')
  var current = 0
  var onGames = false
  var held = false
  var keys = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 }
  var shortcut = !!document.getElementById('jellyfin-trial')
  var opening = false
  function select() {
    if (opening || onGames) return
    if (shortcut && current === 0) {
      opening = true
      status.textContent = 'Opening Jellyfin…'
      window.setTimeout(function () {
        status.textContent = 'Opening unconfirmed. Press Home and ask for a fresh trial.'
      }, 10000)
      window.location.replace('http://' + window.location.hostname + ':8753/web/index.html')
      return
    }
    if (shortcut) {
      status.textContent = tiles[current].textContent + ' is unavailable. Choose Jellyfin to start watching.'
      return
    }
    status.textContent = tiles[current].textContent + ' is unavailable during this navigation test. Try another tile.'
  }
  function bind(tile, index) {
    tile.setAttribute('aria-disabled', shortcut && index === 0 ? 'false' : 'true')
    tile.onfocus = function () {
      if (opening) return
      onGames = false
      current = index
      if (document.getElementById('proof-trial')) return
      if (shortcut) {
        status.textContent = index === 0 ? 'Press OK to open Jellyfin.' : 'Only Jellyfin is available in this trial.'
        return
      }
      status.textContent = 'Navigation test only. Use the arrows to move and OK to check a tile.'
    }
    tile.onclick = function () { if (!opening) { tile.focus(); select() } }
  }
  for (var i = 0; i < tiles.length; i++) bind(tiles[i], i)
  if (gamesBtn) {
    gamesBtn.onfocus = function () {
      if (opening) return
      onGames = true
    }
  }
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || keys[event.key]
    if (code === 13) {
      event.preventDefault()
      if (!held && !event.repeat) select()
      held = true
    } else if (code >= 37 && code <= 40) {
      event.preventDefault()
      if (opening) return
      if (code === 38 && gamesBtn && !onGames) {
        onGames = true
        gamesBtn.focus()
      } else if (code === 40 && onGames) {
        onGames = false
        tiles[current].focus()
      } else if (!onGames && (code === 37 || code === 39)) {
        tiles[move(current, code, tiles.length)].focus()
      }
    }
  })
  document.addEventListener('keyup', function (event) {
    if ((event.keyCode || keys[event.key]) === 13) held = false
  })
  window.onblur = function () { held = false }
  tiles[0].focus()
  var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  var dateLine = document.getElementById('date')
  var greeting = document.getElementById('greeting')
  var restClock = document.getElementById('rest-clock')
  var restDate = document.getElementById('rest-date')
  var themeEl = document.getElementById('theme')
  var theme = null, drawn = 'none', drawnYear // No theme until this session says so.
  function decorate() {
    var next = theme === null ? 'none' : themeOn(theme, clockNow()), year = next === 'newyear' ? toNewYear(clockNow()).year : undefined
    if (!themeEl || (next === drawn && year === drawnYear)) return
    drawn = next
    drawnYear = year
    themeEl.innerHTML = next === 'christmas' ? christmas() : next === 'newyear' ? newYear(year) : ''
  }
  // Midnight. What is due follows from the time alone, so a page that loads late joins in at the right place.
  // `started` is the year this page has greeted and when that began: it's never counted down to or greeted again,
  // whatever the clock does. It ends when the clock on the screen says 12:01, so that never says 12:00 after it, or
  // after a minute if that clock is set back into the old year. The count or it begins with a photo on screen, but a photo
  // that leaves for a moment ends neither. `lowest` keeps the count to the year `counted` from going back up.
  var photoOn = false, started = null, lowest = 10, counted, fireworks = '', midnightTimer
  function midnight(now) {
    if (drawn !== 'newyear') return null
    var next = toNewYear(now), left = next.left
    var greets = { text: 'Happy New Year ' + next.year, greets: true }
    if (started && started.year === next.year) {
      if (left <= -60000 || (left > 0 && monotonic() - started.at >= 60000)) started.over = true
      return started.over || left >= 60000 ? null : greets
    }
    if (!photoOn && counted !== next.year) return null
    if (left <= 0 && left > -60000) {
      started = { year: next.year, at: monotonic() + left }
      return greets
    }
    if (left <= 0 || left > 10000) return null
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null
    lowest = Math.min(counted === next.year ? lowest : 10, Math.ceil(left / 1000))
    counted = next.year
    return { text: String(lowest) }
  }
  // Around midnight every second counts, and the 15 seconds of the clock are too slow.
  function follow(now) {
    if (midnightTimer) clearTimeout(midnightTimer)
    var left = toNewYear(now).left
    if (drawn === 'newyear' && left < 30000 && left > -65000) midnightTimer = setTimeout(tick, Math.max(50, (left % 1000 + 1000) % 1000 + 5))
  }
  // The fireworks a message would cover wait until it's gone, and then each for its own next start ('wait'):
  // they'd be out of turn if they all began again at once, and in the middle of it if they just came back.
  function makeRoom() {
    try {
      var message = document.getElementById('message'), covered = message && message.textContent
      var next = (covered ? 'beside ' : '') + fireworks
      if (themeEl && !covered && /beside/.test(themeEl.className)) {
        var all = themeEl.querySelectorAll('.burst')
        for (var i = 0; i < all.length; i++) if (getComputedStyle(all[i]).visibility === 'hidden') all[i].classList.add('wait')
      }
      if (themeEl && themeEl.className !== next) themeEl.className = next
    } catch (_) {}
  }
  function begins(event) {
    if (event.animationName === 'open') event.target.parentNode.classList.remove('wait')
  }
  if (themeEl && themeEl.addEventListener) {
    themeEl.addEventListener('animationstart', begins)
    themeEl.addEventListener('animationiteration', begins)
  }
  function tick() {
    decorate()
    // The clock goes on whatever happens in here.
    var moment = null
    try {
      moment = midnight(clockNow())
      follow(clockNow())
    } catch (_) {}
    // The last ones of the minute fade out, and are gone with the next look at the clock.
    fireworks = moment && moment.greets ? 'rich' : fireworks === 'rich' ? 'rich over' : ''
    makeRoom()
    var now = new Date(clockNow() + 10 * 3600000)
    var h = now.getUTCHours()
    var time = (h % 12 || 12) + ':' + ('0' + now.getUTCMinutes()).slice(-2) + (h < 12 ? ' AM' : ' PM')
    var date = days[now.getUTCDay()] + ', ' + MONTHS[now.getUTCMonth()] + ' ' + now.getUTCDate()
    var clock = document.getElementById('clock'), look = !moment ? '' : moment.greets ? 'greets' : 'counts'
    clock.textContent = moment ? moment.text : time
    clock.className = look
    if (dateLine) dateLine.textContent = date
    if (restClock) {
      restClock.textContent = moment ? moment.text : time
      // The greeting starts large in the first seconds of the year only, not whenever a page or a theme comes late.
      restClock.className = look === 'greets' && toNewYear(clockNow()).left <= -11000 ? 'greets settled' : look
    }
    if (restDate) restDate.textContent = (look === 'greets' ? time + ' · ' : '') + date
    if (greeting) {
      greeting.textContent = look === 'greets' ? time :
        drawn === 'christmas' ? 'Merry Christmas' : drawn === 'newyear' ? 'Happy New Year' : greet(h)
    }
  }
  tick()
  setInterval(tick, 15000)
  backdrop()
  if (window.hafaBackdrop) {
    window.hafaBackdrop.theme = function (value) {
      if (THEMES.indexOf(value) < 0) value = 'auto'
      if (value === theme) return
      theme = value
      tick()
    }
    // What the Mac's clock said, what the one here said when that arrived, and how long the answer took.
    window.hafaBackdrop.clock = function (host, wall, trip) {
      var first = !heard
      if (!hearClock(host, wall, trip)) return
      // What was counted or greeted by the TV's own clock, before the year is over, was nothing.
      if (first && toNewYear(theTime()).left > 0) {
        started = null
        counted = undefined
      }
      tick()
    }
  }
  if (shortcut) {
    document.getElementById('check').textContent = ''
    return
  }
  var api = window.crypto && window.crypto.subtle
  document.getElementById('check').textContent =
    (window.isSecureContext ? 'Secure context' : 'No secure context') +
    (api && typeof api.generateKey === 'function' ? ' · Key API visible' : ' · Key API unavailable')
})()
