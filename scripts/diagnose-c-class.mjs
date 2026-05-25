// 一次性诊断：找出所有 C 类（无 WhatsApp 身份）读经用户
import fs from 'node:fs/promises'

const local = JSON.parse(await fs.readFile('data/local-data.json', 'utf8'))
const cd = JSON.parse(await fs.readFile('data/contacts.json', 'utf8'))
const users = local.users
const contacts = cd.contacts

console.log('=== C 类候选：user 表里完全没 WhatsApp 身份的读经用户 ===\n')

const cClass = users.filter(u =>
  !u.whatsapp_contact_id && !u.whatsapp_lid && !u.whatsapp_phone && !u.phone
)

cClass.forEach(u => {
  const linkedContact = contacts.find(c => (c.linkedUserIds || []).map(String).includes(String(u.id)))
  console.log('  user', u.id, '|', u.name)
  console.log('    frozen:', u.frozen, '| isRead:', u.isRead, '| unreadDays:', u.unreadDays)
  console.log('    primaryGroupId:', u.primaryGroupId)
  if (linkedContact) {
    console.log('    -> contact', linkedContact.id, '| phones=' + (linkedContact.phones || []).length, '| jids=' + (linkedContact.whatsappJids || []).length)
  } else {
    console.log('    -> contact (无)')
  }
  console.log()
})

console.log('合计 C 类候选:', cClass.length)

console.log('\n=== 同维度查 contact ===')
console.log('（contact 已 link 某 user 但 contact 自己也没 WhatsApp 身份）\n')
contacts.forEach(c => {
  if ((c.linkedUserIds || []).length === 0) return
  if ((c.whatsappJids || []).length > 0) return
  if ((c.phones || []).length > 0) return
  const u = users.find(uu => String(uu.id) === String(c.linkedUserIds[0]))
  console.log('  contact', c.id, '|', c.displayName, '-> user', c.linkedUserIds[0], '(' + (u?.name || '?') + ')')
})
