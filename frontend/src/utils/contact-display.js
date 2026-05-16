const AVATAR_PALETTE = [
  '#bfdbfe',
  '#bbf7d0',
  '#fde68a',
  '#fbcfe8',
  '#e9d5ff',
  '#fed7aa',
  '#a7f3d0',
  '#fecaca'
]

export function isNumericName(name) {
  return /^\d+$/.test(String(name || ''))
}

export function bestName(contact = {}) {
  if (contact.displayName && !isNumericName(contact.displayName)) return contact.displayName
  if (contact.pushName && !isNumericName(contact.pushName)) return contact.pushName
  return contact.displayName || contact.pushName || '-'
}

export function avatarInitial(contact) {
  const name = bestName(contact)
  if (!name || name === '-') return '?'
  const ch = name.trim().charAt(0)
  return ch ? ch.toUpperCase() : '?'
}

export function avatarColor(contact = {}) {
  const key = String(contact.id || bestName(contact) || '')
  let hash = 0
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]
}
