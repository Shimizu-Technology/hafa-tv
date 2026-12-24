// Who may do what with photos. The one place to change when members get their own rights.
const rights = {
  edit: ['owner'], // Hide, delete to "Recently deleted", restore, turn, albums.
  removeForGood: ['owner'] // "Delete now" and "Empty".
}

export const rolesThatMay = right => rights[right]
export const mayDoWithPhotos = (identity, right) => rights[right].includes(identity.role)
