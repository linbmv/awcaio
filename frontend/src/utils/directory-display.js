export const genderOptions = [
  { value: 'unknown', label: '未知' },
  { value: 'male', label: '男' },
  { value: 'female', label: '女' }
]

export const faithOptions = [
  { value: 'unknown', label: '未知' },
  { value: 'believer', label: '主内' },
  { value: 'gospel_friend', label: '福音' },
  { value: 'visitor', label: '访客' }
]

export const statusOptions = [
  { value: 'unknown', label: '未知' },
  { value: 'in_church', label: '教会' },
  { value: 'left', label: '离开' },
  { value: 'deceased', label: '天家' }
]

export const decidedOptions = [
  { value: '', label: '未知' },
  { value: 'true', label: '已决志' },
  { value: 'false', label: '未决志' }
]

export const baptizedOptions = [
  { value: '', label: '未知' },
  { value: 'true', label: '已受浸' },
  { value: 'false', label: '未受浸' }
]

export function initials(name = '') {
  return String(name || '?').trim().slice(0, 1).toUpperCase() || '?'
}

export function faithLabel(value) {
  return ({
    gospel_friend: '福音',
    believer: '主内',
    visitor: '访客',
    brother: '主内',
    sister: '主内',
    unknown: '身份未填写'
  })[value] || '身份未填写'
}

export function statusLabel(value) {
  return ({ in_church: '教会', left: '离开', deceased: '天家', unknown: '状态未填写' })[value] || '状态未填写'
}

export function genderLabel(value) {
  return ({ male: '男', female: '女', unknown: '未知' })[value] || '未知'
}

export function baptizedLabel(value) {
  if (value === true) return '已受浸'
  if (value === false) return '未受浸'
  return '未知'
}

export function decidedLabel(value) {
  if (value === true) return '已决志'
  if (value === false) return '未决志'
  return '未知'
}

export function displayValue(value) {
  return String(value || '').trim() || '未填写'
}
