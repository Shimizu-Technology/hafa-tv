import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClock } from './clock.mjs'

const at = text => new Date(text)

test('the time there, and the day only when it is another one than at home', () => {
  const seattle = createClock('America/Los_Angeles', 'Pacific/Guam')
  assert.equal(seattle(at('2026-12-18T14:40:00Z')), 'Friday 6:40 AM', 'Saturday at home')
  assert.equal(seattle(at('2026-12-18T12:40:00Z')), '4:40 AM', 'Friday at home too')
  assert.equal(createClock('Asia/Tokyo', 'Pacific/Guam')(at('2026-12-18T14:30:00Z')), 'Friday 11:30 PM')
  assert.equal(createClock('Pacific/Guam', 'Pacific/Guam')(at('2026-12-18T14:40:00Z')), '12:40 AM')
  assert.equal(createClock('America/St_Johns', 'America/New_York')(at('2026-12-18T15:30:00Z')), '12:00 PM', 'noon, and half an hour off')
})

test('over midnight there, and over midnight at home', () => {
  const clock = createClock('Asia/Tokyo', 'Pacific/Guam') // An hour behind.
  assert.deepEqual(['13:59', '14:00', '14:59', '15:00'].map(time => clock(at(`2026-12-18T${time}:00Z`))),
    ['10:59 PM', 'Friday 11:00 PM', 'Friday 11:59 PM', '12:00 AM'])
})

test('summer time comes and goes there while home has none', () => {
  const clock = createClock('America/Los_Angeles', 'Pacific/Guam')
  assert.deepEqual(['2027-03-14T09:59:00Z', '2027-03-14T10:00:00Z'].map(text => clock(at(text))), ['1:59 AM', '3:00 AM'])
  assert.deepEqual(['2027-11-07T08:59:00Z', '2027-11-07T09:00:00Z'].map(text => clock(at(text))), ['1:59 AM', '1:00 AM'])
})
