"use strict";
// Calendar-only contract v2. DOB is the source; legacy month caches are never ages.
const TIME_ZONE = 'America/Lima';
function limaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) return null;
  return { year, month, day };
}
function ageFields(dob, asOf = limaDate()) {
  const birth = parseDate(dob), today = parseDate(asOf);
  let years = null;
  if (birth && today && dob <= asOf) {
    years = today.year - birth.year - (today.month < birth.month || (today.month === birth.month && today.day < birth.day) ? 1 : 0);
  }
  return { age: years, age_years: years, age_unit: 'years', age_contract_version: 2,
    age_as_of: today ? asOf : null, age_status: years === null ? 'unknown' : 'derived' };
}
function completedMonths(dob, asOf = limaDate()) {
  if (ageFields(dob, asOf).age_years === null) return null;
  const birth = parseDate(dob), today = parseDate(asOf);
  return (today.year - birth.year) * 12 + today.month - birth.month - (today.day < birth.day ? 1 : 0);
}
function registrationAge(body, asOf = limaDate()) {
  const fields = ageFields(body.fechaNacimiento, asOf);
  if (fields.age_years === null) return { error: 'DOB_INVALID', message: 'Ingresa una fecha de nacimiento válida que no sea futura.' };
  if (body.age_contract_version !== undefined && body.age_contract_version !== 2) return { error: 'AGE_CONTRACT_UNSUPPORTED', message: 'La versión de edad no es compatible.' };
  if (body.age_contract_version === 2 && (body.age_unit !== 'years' ||
      (body.age_years !== undefined && (!Number.isInteger(body.age_years) || body.age_years !== fields.age_years)) ||
      (body.age_as_of !== undefined && body.age_as_of !== asOf))) {
    return { error: 'AGE_CONTRACT_MISMATCH', message: 'La edad debe coincidir con la fecha de nacimiento y la fecha actual de Lima.' };
  }
  return { fields, months: completedMonths(body.fechaNacimiento, asOf) };
}
function inAgeRange(years, min, max) {
  return Number.isInteger(years) && years >= 0 && Number.isFinite(min) && Number.isFinite(max) && years >= min && years < max;
}
module.exports = { limaDate, parseDate, ageFields, completedMonths, registrationAge, inAgeRange };
