function hasValidGender(value) {
  const gender = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return gender === '1' || gender === '2' || gender === '男' || gender === '女' || gender === 'male' || gender === 'female' || gender === 'm' || gender === 'f';
}

function hasValidAgeOrBirthday(member) {
  const birthday = String((member && member.birthday) || '').trim();
  if (birthday && /^\d{4}-\d{2}-\d{2}/.test(birthday)) return true;
  const ageVal = member && (member.ageLabel || member.age);
  const age = Number(ageVal);
  return Number.isFinite(age) && age > 0;
}

function getMissingPatientFields(member) {
  if (!member) return ['就诊人信息'];
  const missing = [];
  const name = String(member.name || '').trim();
  if (!name) missing.push('姓名');
  const phone = String(member.phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) missing.push('手机号');
  const gender = member.gender || member.genderLabel;
  if (!hasValidGender(gender)) missing.push('性别');
  if (!hasValidAgeOrBirthday(member)) missing.push('出生日期');
  return missing;
}

module.exports = {
  getMissingPatientFields,
};
