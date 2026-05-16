import { normalizePhoneValue } from '../../repositories/_shared.js';
import {
  buildProfilesWithUpdates,
  readProfiles,
  writeProfiles,
} from '../../repositories/contact-profiles-repository.js';
import { readFirstSheetRows, writeWorkbookRows } from '../../utils/simple-xlsx.js';

const EXPORT_HEADERS = [
  'Marker', 'Name', '姓名', 'Birth Year', 'Birth Date', 'Phone Number', 'Home Phone',
  'Announcement Group', 'Chat Group', 'Email', 'District', 'Address',
  'Status', 'Directory Groups', 'Note'
];

const MAX_CONTACT_IMPORT_ROWS = 5000;
const SPREADSHEET_ZIP_LIMITS = Object.freeze({
  maxEntries: 64,
  maxCompressedBytes: 5 * 1024 * 1024,
  maxEntryBytes: 4 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxCompressionRatio: 200,
});

const ARCHIVE_TEXT = /归档|archiv|inactive|stopped|stop attending|back to|move to|moved to|did not meet|not meet|离开/i;
const HOME_PHONE_TEXT = /住宅|家庭|家用|home|house|residential/i;

function cleanText(value, maxLength = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeKey(value) {
  return cleanText(value).toLowerCase().replace(/[\s,，。.'’*()（）-]+/g, '');
}

function canonicalHeader(value, index) {
  const key = normalizeKey(value);
  if ((!key && index === 0) || key === 'marker') return 'marker';
  if (['name', 'englishname', '英文名'].includes(key)) return 'englishName';
  if (['姓名', 'chinesename', '中文名'].includes(key)) return 'chineseName';
  if (['birthyear', '出生年份'].includes(key)) return 'birthYear';
  if (['birthdate', 'birthday', '出生日期'].includes(key)) return 'birthDate';
  if (['phonenumber', 'mobilephone', 'phone', '手机号', '手机'].includes(key)) return 'mobilePhone';
  if (['homephone', '住宅电话', '家庭电话'].includes(key)) return 'homePhone';
  if (['announcementgroup', '通告群'].includes(key)) return 'announcementGroup';
  if (['chatgroup', '聊天群'].includes(key)) return 'chatGroup';
  if (['email', '邮箱'].includes(key)) return 'email';
  if (['district', '区域'].includes(key)) return 'district';
  if (['address', 'homeaddress', '住址', '家庭住址'].includes(key)) return 'address';
  if (['status', '状态'].includes(key)) return 'status';
  if (['directorygroups', 'directorygroup', '目录分组'].includes(key)) return 'directoryGroups';
  if (['note', 'notes', '备注'].includes(key)) return 'note';
  return '';
}

function normalizeSpreadsheetPhone(value) {
  const raw = cleanText(value, 80);
  if (!raw) return '';
  if (/[eE.]/.test(raw) && Number.isFinite(Number(raw))) {
    return normalizePhoneValue(Number(raw).toFixed(0));
  }
  return normalizePhoneValue(raw);
}

function normalizeSpreadsheetDate(value) {
  const raw = cleanText(value, 40);
  if (!raw || /^\d{4}$/.test(raw)) return '';
  const normalized = raw.replace(/[/.]/g, '-');
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return '';
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function splitList(value) {
  return [...new Set(
    cleanText(value, 300)
      .split(/[，,;；/]/)
      .map(item => cleanText(item, 60))
      .filter(Boolean)
  )];
}

function extractNameAndNotes(rawName) {
  const notes = [];
  const withoutNotes = cleanText(rawName, 200)
    .replace(/\(([^)]*)\)/g, (_match, note) => {
      if (cleanText(note)) notes.push(cleanText(note, 160));
      return '';
    })
    .replace(/\*/g, '')
    .trim();
  return { name: withoutNotes, notes };
}

function valueAt(row, headerMap, key) {
  const index = headerMap.get(key);
  return index === undefined ? '' : cleanText(row[index]);
}

function buildHeaderMap(headerRow = []) {
  const map = new Map();
  for (let index = 0; index < headerRow.length; index += 1) {
    const value = headerRow[index];
    const key = canonicalHeader(value, index);
    if (key && !map.has(key)) map.set(key, index);
  }
  return map;
}

function isSectionRow(record) {
  const hasContactData = record.chineseName || record.mobilePhone || record.homePhone
    || record.email || record.address || record.birthYear || record.district;
  return !hasContactData && /(joining services online|did not meet|不在泛亚|线上参加)/i.test(record.rawEnglish);
}

function parseRecord(row, headerMap, rowNumber) {
  const rawEnglish = valueAt(row, headerMap, 'englishName');
  const { name: englishName, notes: nameNotes } = extractNameAndNotes(rawEnglish);
  const record = {
    rowNumber,
    marker: valueAt(row, headerMap, 'marker'),
    rawEnglish,
    englishName,
    chineseName: valueAt(row, headerMap, 'chineseName'),
    birthYear: valueAt(row, headerMap, 'birthYear').replace(/\.0$/, ''),
    birthDate: normalizeSpreadsheetDate(valueAt(row, headerMap, 'birthDate')),
    mobilePhone: normalizeSpreadsheetPhone(valueAt(row, headerMap, 'mobilePhone')),
    homePhone: normalizeSpreadsheetPhone(valueAt(row, headerMap, 'homePhone')),
    announcementGroup: valueAt(row, headerMap, 'announcementGroup'),
    chatGroup: valueAt(row, headerMap, 'chatGroup'),
    email: valueAt(row, headerMap, 'email', 254),
    district: valueAt(row, headerMap, 'district'),
    address: valueAt(row, headerMap, 'address'),
    status: valueAt(row, headerMap, 'status'),
    directoryGroups: valueAt(row, headerMap, 'directoryGroups'),
    note: valueAt(row, headerMap, 'note'),
    nameNotes,
  };
  if (isSectionRow(record)) return null;
  if (!record.englishName && !record.chineseName && !record.mobilePhone && !record.email) return null;
  return record;
}

function recordToContactParts(record) {
  const displayName = record.chineseName || record.englishName || record.mobilePhone;
  const phones = [
    record.mobilePhone ? { number: record.mobilePhone, label: '手机', isPrimary: true } : null,
    record.homePhone ? { number: record.homePhone, label: '住宅', isPrimary: false } : null,
  ].filter(Boolean);
  const flagText = [record.status, record.marker, ...record.nameNotes].join(' ');
  const directoryGroups = splitList(record.directoryGroups || record.district);
  return {
    displayName,
    phones,
    tags: buildTags(record),
    directoryGroupIds: directoryGroups,
    archiveStatus: ARCHIVE_TEXT.test(flagText) ? 'archived' : 'active',
    note: buildNote(record),
    profile: buildProfile(record),
  };
}

function buildTags(record) {
  return [
    /^y$/i.test(record.announcementGroup) ? 'announcement_group' : '',
    /^y$/i.test(record.chatGroup) ? 'chat_group' : '',
  ].filter(Boolean);
}

function buildProfile(record) {
  return {
    englishName: record.englishName,
    birthDate: record.birthDate,
    email: record.email,
    homeAddress: record.address,
  };
}

function buildNote(record) {
  const notes = [...record.nameNotes];
  if (record.birthYear && !record.birthDate) notes.push(`出生年份：${record.birthYear}`);
  if (record.note) notes.push(record.note);
  if (record.announcementGroup && !/^y$/i.test(record.announcementGroup)) {
    notes.push(`Announcement Group: ${record.announcementGroup}`);
  }
  if (record.chatGroup && !/^y$/i.test(record.chatGroup)) {
    notes.push(`Chat Group: ${record.chatGroup}`);
  }
  return notes.join('\n');
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  return items.filter(item => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function appendUniqueText(existing, incoming) {
  if (!incoming) return existing || '';
  if (!existing) return incoming;
  return existing.includes(incoming) ? existing : `${existing}\n${incoming}`;
}

function importedNameCanReplace(contact = {}) {
  const current = cleanText(contact.displayName);
  return !current || /^\d+$/.test(current) || contact.source === 'spreadsheet_import';
}

function mergeContact(contact, parts, now) {
  return {
    ...contact,
    displayName: importedNameCanReplace(contact) ? parts.displayName : contact.displayName,
    phones: uniqueBy([...(contact.phones || []), ...parts.phones], item => normalizePhoneValue(item?.number)),
    tags: uniqueBy([...(contact.tags || []), ...parts.tags], item => item),
    note: appendUniqueText(contact.note, parts.note),
    archiveStatus: parts.archiveStatus,
    directoryVisibility: contact.directoryVisibility || 'full',
    directoryGroupIds: uniqueBy([...(contact.directoryGroupIds || []), ...parts.directoryGroupIds], item => item),
    source: contact.source || 'spreadsheet_import',
    updatedAt: now,
  };
}

function createContact(parts, contacts, now) {
  const key = normalizeKey(parts.phones[0]?.number || parts.displayName).slice(0, 80) || String(Date.now());
  let id = `ct_sheet_${key}`;
  let suffix = 1;
  while (contacts.some(contact => contact.id === id)) id = `ct_sheet_${key}_${suffix++}`;
  return mergeContact({
    id,
    displayName: '',
    pushName: '',
    phones: [],
    whatsappJids: [],
    tags: [],
    note: '',
    linkedUserIds: [],
    source: 'spreadsheet_import',
    createdAt: now,
  }, parts, now);
}

function findMatchingContactIndex(contacts, parts, profiles = {}) {
  const phones = new Set(parts.phones.map(item => normalizePhoneValue(item.number)));
  const nameKey = normalizeKey(parts.displayName);
  const englishKey = normalizeKey(parts.profile.englishName);
  return contacts.findIndex(contact => {
    const contactPhones = (contact.phones || []).map(item => normalizePhoneValue(item.number));
    if (contactPhones.some(phone => phones.has(phone))) return true;
    const profile = profiles[contact.id] || {};
    const names = [contact.displayName, contact.pushName, profile.englishName]
      .map(normalizeKey)
      .filter(Boolean);
    return (nameKey && names.includes(nameKey)) || (englishKey && names.includes(englishKey));
  });
}

function parseContactSpreadsheet(buffer) {
  const rows = readFirstSheetRows(buffer, { limits: SPREADSHEET_ZIP_LIMITS });
  if (rows.length < 2) throw new Error('表格没有可导入的数据行');
  if (rows.length - 1 > MAX_CONTACT_IMPORT_ROWS) {
    throw new Error(`单次导入联系人不能超过 ${MAX_CONTACT_IMPORT_ROWS} 行`);
  }
  const headerMap = buildHeaderMap(rows[0]);
  return rows.slice(1)
    .map((row, index) => parseRecord(row, headerMap, index + 2))
    .filter(Boolean)
    .map(record => ({ record, parts: recordToContactParts(record) }));
}

function applyParsedContacts(parsed, data, profiles, now) {
  const contacts = Array.isArray(data.contacts) ? [...data.contacts] : [];
  const profileUpdates = {};
  const stats = { created: 0, updated: 0, skipped: 0, total: parsed.length };

  for (const { parts } of parsed) {
    const index = findMatchingContactIndex(contacts, parts, profiles.profiles || {});
    const contact = index >= 0 ? mergeContact(contacts[index], parts, now) : createContact(parts, contacts, now);
    if (index >= 0) {
      contacts[index] = contact;
      stats.updated += 1;
    } else {
      contacts.push(contact);
      stats.created += 1;
    }
    profileUpdates[contact.id] = { ...(profileUpdates[contact.id] || {}), ...parts.profile };
  }

  return { contacts, profileUpdates, stats };
}

async function writeImportResult({ db, profileRepo, previousProfiles, nextContacts, nextProfiles }) {
  const profileWriter = profileRepo.writeProfiles || writeProfiles;
  // 先写详情；若联系人主表写入失败，立即回滚详情，避免导入半状态。
  await profileWriter(nextProfiles);
  try {
    await db.writeContacts(nextContacts);
  } catch (error) {
    try {
      await profileWriter(previousProfiles);
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  }
}

async function importContactSpreadsheet(
  buffer,
  db,
  profileRepo = { readProfiles, writeProfiles, buildProfilesWithUpdates },
) {
  const parsed = parseContactSpreadsheet(buffer);
  const data = await db.readContacts();
  const profiles = await profileRepo.readProfiles();
  const now = new Date().toISOString();
  const { contacts, profileUpdates, stats } = applyParsedContacts(parsed, data, profiles, now);
  const profileBuilder = profileRepo.buildProfilesWithUpdates || buildProfilesWithUpdates;
  const nextProfiles = profileBuilder(profiles, profileUpdates, now);
  await writeImportResult({
    db,
    profileRepo,
    previousProfiles: profiles,
    nextContacts: { ...data, contacts },
    nextProfiles,
  });
  return stats;
}

function splitPhones(phones = []) {
  const home = phones.find(item => HOME_PHONE_TEXT.test(item?.label || ''));
  const mobile = phones.find(item => item !== home);
  return { mobile: mobile?.number || '', home: home?.number || '' };
}

function birthYearFromNote(note = '') {
  return (String(note).match(/出生年份[:：]\s*(\d{4})/) || [])[1] || '';
}

async function exportContactSpreadsheet(db, profileRepo = { readProfiles }) {
  const [data, profiles] = await Promise.all([db.readContacts(), profileRepo.readProfiles()]);
  const rows = [EXPORT_HEADERS];
  for (const contact of [...(data.contacts || [])].sort((a, b) => cleanText(a.displayName).localeCompare(cleanText(b.displayName), 'zh-CN'))) {
    const profile = profiles.profiles?.[contact.id] || {};
    const phones = splitPhones(contact.phones || []);
    rows.push([
      contact.archiveStatus === 'archived' ? 'x' : '',
      profile.englishName || contact.pushName || '',
      contact.displayName || '',
      birthYearFromNote(contact.note),
      profile.birthDate || '',
      phones.mobile,
      phones.home,
      (contact.tags || []).includes('announcement_group') ? 'Y' : '',
      (contact.tags || []).includes('chat_group') ? 'Y' : '',
      profile.email || '',
      (contact.directoryGroupIds || [])[0] || '',
      profile.homeAddress || '',
      contact.archiveStatus || 'active',
      (contact.directoryGroupIds || []).join(', '),
      contact.note || '',
    ]);
  }
  return writeWorkbookRows(rows, 'Contacts');
}

export {
  EXPORT_HEADERS,
  MAX_CONTACT_IMPORT_ROWS,
  exportContactSpreadsheet,
  importContactSpreadsheet,
  parseContactSpreadsheet,
};
