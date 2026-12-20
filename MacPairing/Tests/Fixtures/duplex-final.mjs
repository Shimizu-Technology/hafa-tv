// Hold all output until the parent has closed stdin, then exit successfully
// even in the deliberately truncated case. Exit status alone cannot verify EOF.
import assert from 'node:assert/strict'

let input = ''
for await (const chunk of process.stdin) input += chunk
const lines = input.trimEnd().split('\n')
assert.equal(lines.length, 3)
assert.equal(lines[0], 'N{"op":"ready"}')
assert.equal(lines[1], 'N{"op":"sessionEnded","generation":1}')
assert.equal(lines[2], 'O{"action":"stopBeforeLaunch","revision":1}')
process.stdout.write('O{"revision":2,"state":"ended"}\n')
if (process.env.TRUNCATE === '1') process.stdout.write('O{"revision":3')
