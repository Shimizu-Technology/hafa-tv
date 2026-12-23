import { ControlError } from './devices.mjs'

const memberReceipt = Object.freeze({ message: 'Sent to an owner to check' })

export function uploadRecords(db, { select, addPhoto, event, now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photo_resends (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS upload_receipts (
      device TEXT NOT NULL REFERENCES devices(id), request TEXT NOT NULL,
      source_hash TEXT NOT NULL, photo TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY (device, request)
    );
    CREATE INDEX IF NOT EXISTS upload_receipt_age ON upload_receipts(created);
  `)
  const mark = db.prepare('INSERT OR IGNORE INTO photo_resends VALUES (?)')
  const clear = db.prepare('DELETE FROM photo_resends WHERE photo = ?')
  const resends = db.prepare('SELECT photo FROM photo_resends')
  const receipt = db.prepare('SELECT source_hash, photo, role FROM upload_receipts WHERE device = ? AND request = ?')
  const save = db.prepare('INSERT INTO upload_receipts VALUES (?, ?, ?, ?, ?, ?)')
  const prune = db.prepare('DELETE FROM upload_receipts WHERE created <= ?')

  function result(row, identity) {
    if (!row) return null
    if (identity.role !== 'owner' || row.role !== 'owner') return memberReceipt
    return { photo: select.get(row.photo) ?? { id: row.photo, state: 'deleted' } }
  }

  return {
    resends: () => new Set(resends.all().map(row => row.photo)),
    clearResend: id => clear.run(id),
    prune: cutoff => prune.run(cutoff),
    receipt(id, identity) { return result(receipt.get(identity.id, id), identity) },
    upload(id, identity, { sourceHash, preparedHash, libraryHash, photo, thumbnail }) {
      const previous = receipt.get(identity.id, id)
      if (previous) {
        if (previous.source_hash !== sourceHash) throw new ControlError(409, 'upload-request-used')
        return result(previous, identity)
      }
      const state = identity.role === 'owner' ? 'shown' : 'waiting'
      const { id: photoId, alreadyKnown } = addPhoto({
        state, source: 'upload', actor: identity.id,
        digests: [sourceHash, preparedHash, libraryHash], photo, thumbnail
      })
      const time = now()
      if (alreadyKnown) {
        mark.run(photoId)
        event.run(identity.id, 'upload-repeat', photoId, time)
      }
      save.run(identity.id, id, sourceHash, photoId, identity.role, time)
      return result({ photo: photoId, role: identity.role }, identity)
    }
  }
}
