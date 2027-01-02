/* One AVC sample per fragment. This writer only handles progressive, video-only AVC. */
(function (root) {
  'use strict'
  const bytes = (...values) => new Uint8Array(values)
  const zero = size => new Uint8Array(size)
  const u16 = n => bytes(n >>> 8, n)
  const u32 = n => bytes(n >>> 24, n >>> 16, n >>> 8, n)
  const text = s => Uint8Array.from(s, c => c.charCodeAt(0))
  function concat(...parts) {
    const result = zero(parts.reduce((size, part) => size + part.length, 0))
    let at = 0
    for (const part of parts) { result.set(part, at); at += part.length }
    return result
  }
  const box = (type, ...parts) => concat(u32(8 + parts.reduce((size, part) => size + part.length, 0)), text(type), ...parts)
  const full = (type, flags, ...parts) => box(type, u32(flags), ...parts)
  const matrix = concat(u32(65536), zero(12), u32(65536), zero(12), u32(1073741824))
  const timescale = 90000
  function init(width, height, avcc, fps = 60, duration = 'live') {
    const ticks = duration === 'long' ? timescale * 120 : 0
    const ftyp = box('ftyp', text('iso6'), u32(1), text('iso6isomavc1mp41'))
    const mvhd = full('mvhd', 0, zero(8), u32(timescale), u32(ticks), u32(65536), u16(256), zero(10), matrix, zero(24), u32(2))
    const tkhd = full('tkhd', 7, zero(8), u32(1), zero(4), u32(ticks), zero(16), matrix, u32(width * 65536), u32(height * 65536))
    const mdhd = full('mdhd', 0, zero(8), u32(timescale), u32(ticks), u16(0x55c4), zero(2))
    const hdlr = full('hdlr', 0, zero(4), text('vide'), zero(13))
    const avc1 = box('avc1', zero(6), u16(1), zero(16), u16(width), u16(height),
      u32(0x480000), u32(0x480000), zero(4), u16(1), zero(32), u16(24), u16(65535), box('avcC', avcc))
    const stbl = box('stbl', full('stsd', 0, u32(1), avc1), full('stts', 0, zero(4)),
      full('stsc', 0, zero(4)), full('stsz', 0, zero(8)), full('stco', 0, zero(4)))
    const minf = box('minf', full('vmhd', 1, zero(8)), box('dinf', full('dref', 0, u32(1), full('url ', 1))), stbl)
    const mvex = box('mvex', full('mehd', 0, u32(ticks)), full('trex', 0, u32(1), u32(1), u32(timescale / fps), zero(8)))
    return concat(ftyp, box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)), mvex))
  }

  // `long`: how many pictures' time it stands. Then that's written in it too, where media.js finds it and when it begins. Without it, it's one.
  function fragment(id, sample, key, fps = 60, long = 0) {
    const mfhd = full('mfhd', 0, u32(id))
    const tfhd = full('tfhd', 0x020000, u32(1))
    const tfdt = full('tfdt', 0, u32((id - 1) * timescale / fps))
    // 8 for moof, 8 for traf, 28 for trun (32 with a duration), and 8 for the mdat header.
    const offset = (long ? 56 : 52) + mfhd.length + tfhd.length + tfdt.length
    const trun = full('trun', long ? 0x000701 : 0x000601, u32(1), u32(offset), ...(long ? [u32(long * timescale / fps)] : []), u32(sample.length), u32(key ? 0x02000000 : 0x01010000))
    return concat(box('moof', mfhd, box('traf', tfhd, tfdt, trun)), box('mdat', sample))
  }

  function unescape(nal) {
    const result = []
    for (let i = 1, zeros = 0; i < nal.length; i++) {
      if (zeros === 2 && nal[i] === 3) { zeros = 0; continue }
      result.push(nal[i])
      zeros = nal[i] === 0 ? zeros + 1 : 0
    }
    return result
  }

  function reader(data) {
    let at = 0
    function bit() {
      if (at >= data.length * 8) throw new Error('short AVC parameter set')
      const index = at++
      return (data[index >>> 3] >>> (7 - (index & 7))) & 1
    }
    function ue() {
      let leading = 0
      while (!bit()) if (++leading > 30) throw new Error('long AVC integer')
      let value = 1
      while (leading--) value = value * 2 + bit()
      return value - 1
    }
    return { bit, ue, skip(count) { while (count--) bit() }, position: () => at }
  }

  function skipHrd(bits) {
    const count = bits.ue() + 1
    if (count > 32) throw new Error('AVC HRD entry count')
    bits.skip(8)
    for (let i = 0; i < count; i++) { bits.ue(); bits.ue(); bits.skip(1) }
    bits.skip(20)
  }

  function skipVui(bits) {
    if (bits.bit()) {
      let extended = 1
      for (let i = 0; i < 8; i++) extended &= bits.bit()
      if (extended) bits.skip(32)
    }
    if (bits.bit()) bits.skip(1)
    if (bits.bit()) { bits.skip(4); if (bits.bit()) bits.skip(24) }
    if (bits.bit()) { bits.ue(); bits.ue() }
    if (bits.bit()) bits.skip(65)
    const nal = bits.bit()
    if (nal) skipHrd(bits)
    const vcl = bits.bit()
    if (vcl) skipHrd(bits)
    if (nal || vcl) bits.skip(1)
    bits.skip(1) // pic_struct_present_flag
  }

  function lowDelaySps(nal) {
    const raw = unescape(nal)
    if ((nal[0] & 31) !== 7 || (raw[0] !== 66 && raw[0] !== 100)) throw new Error('expected AVC baseline or high SPS')
    const bits = reader(raw)
    bits.skip(24)
    bits.ue() // sps id
    if (raw[0] === 100) {
      const chroma = bits.ue()
      if (chroma > 3) throw new Error('AVC chroma format')
      if (chroma === 3) bits.skip(1)
      bits.ue(); bits.ue() // luma and chroma bit depth
      bits.skip(1)
      if (bits.bit()) {
        for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
          if (!bits.bit()) continue
          let previous = 8, next = 8
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (next) {
              const code = bits.ue()
              const delta = code % 2 ? (code + 1) / 2 : -code / 2
              next = (previous + delta + 256) & 255
            }
            if (next) previous = next
          }
        }
      }
    }
    bits.ue() // log2_max_frame_num_minus4
    const order = bits.ue()
    if (order === 0) bits.ue()
    if (order === 1) {
      bits.skip(1)
      bits.ue(); bits.ue() // signed Exp-Golomb fields have the same code length
      const cycle = bits.ue()
      if (cycle > 255) throw new Error('AVC picture order count')
      for (let i = 0; i < cycle; i++) bits.ue()
    }
    const refs = bits.ue()
    if (refs > 16) throw new Error('AVC reference count')
    bits.skip(1)
    bits.ue(); bits.ue()
    if (!bits.bit()) bits.skip(1)
    bits.skip(1)
    if (bits.bit()) for (let i = 0; i < 4; i++) bits.ue()
    const vuiAt = bits.position()
    const vui = bits.bit()
    if (vui) skipVui(bits)
    const restrictAt = bits.position()
    let restrictions = [1, 2, 1, 16, 16] // motion vectors, byte/bit denominators, horizontal/vertical MV lengths
    if (vui && bits.bit()) {
      restrictions = [bits.bit(), bits.ue(), bits.ue(), bits.ue(), bits.ue()]
      const reorder = bits.ue()
      const buffer = bits.ue()
      if (reorder === 0 && buffer === Math.max(1, refs)) return { nal, refs, buffer, rewritten: false }
    }
    const prefix = reader(raw)
    const out = []
    while (prefix.position() < (vui ? restrictAt : vuiAt)) out.push(prefix.bit())
    if (!vui) out.push(1, 0, 0, 0, 0, 0, 0, 0, 0)
    function writeUe(n) {
      const bin = (n + 1).toString(2)
      for (let i = 1; i < bin.length; i++) out.push(0)
      for (const bit of bin) out.push(Number(bit))
    }
    const buffer = Math.max(1, refs)
    out.push(1, restrictions[0])
    for (const value of [...restrictions.slice(1), 0, buffer]) writeUe(value)
    out.push(1)
    while (out.length % 8) out.push(0)
    const escaped = [nal[0]]
    for (let i = 0, zeros = 0; i < out.length; i += 8) {
      let value = 0
      for (let j = 0; j < 8; j++) value = (value << 1) | out[i + j]
      if (zeros === 2 && value <= 3) { escaped.push(3); zeros = 0 }
      escaped.push(value)
      zeros = value === 0 ? zeros + 1 : 0
    }
    return { nal: bytes(...escaped), refs, buffer, rewritten: true }
  }

  function lowDelayConfig(source) {
    const data = new Uint8Array(source)
    const count = data[5] & 31
    if (data[0] !== 1 || (data[4] & 3) !== 3 || !count) throw new Error('expected four-byte AVC lengths')
    let at = 6, rewritten = false, buffer = 0
    const sps = []
    for (let i = 0; i < count; i++) {
      const len = data[at] * 256 + data[at + 1]
      const result = lowDelaySps(data.subarray(at + 2, at + 2 + len))
      at += 2 + len
      rewritten ||= result.rewritten
      buffer = Math.max(buffer, result.buffer)
      sps.push(u16(result.nal.length), result.nal)
    }
    if (at >= data.length || !data[at]) throw new Error('missing AVC PPS')
    const codec = 'avc1.' + Array.from(data.subarray(1, 4), n => n.toString(16).padStart(2, '0')).join('')
    return { avcc: concat(data.subarray(0, 6), ...sps, data.subarray(at)), codec, rewritten, buffer }
  }

  function lowDelaySample(sample) {
    const view = new DataView(sample.buffer, sample.byteOffset, sample.byteLength)
    let slices = false
    let idr = false
    const parts = []
    for (let at = 0; at < sample.length;) {
      const end = at + 4 + view.getUint32(at)
      if (end > sample.length || end <= at + 4) throw new Error('short AVC sample')
      const nal = sample.subarray(at + 4, end)
      const type = nal[0] & 31
      if (type === 1 || type === 5) {
        const bits = reader(unescape(nal.subarray(0, 24)))
        bits.ue()
        if (bits.ue() % 5 === 1) throw new Error('AVC B picture')
        slices = true
        idr ||= type === 5
      }
      // avc1 carries parameter sets in avcC. Keep in-band SPS from undoing the VUI restriction.
      if (type !== 7 && type !== 8) parts.push(sample.subarray(at, end))
      at = end
    }
    if (!slices) throw new Error('missing AVC picture')
    return { data: parts.length === 1 ? parts[0] : concat(...parts), idr }
  }

  root.HafaStageMp4 = { init, fragment, lowDelayConfig, lowDelaySample }
}(window))
