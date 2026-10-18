const test = require('node:test');
const assert = require('node:assert/strict');
const { ageFields, completedMonths, registrationAge, limaDate, inAgeRange } = require('../utils/age');
const asOf = '2026-10-17';
for (const [dob, expected] of [['2020-10-16',6],['2020-10-17',6],['2020-10-18',5],['2026-10-17',0],['2026-02-01',0],[null,null],['',null],['2026-10-18',null],['2025-02-29',null],['2020-2-01',null],['0000-01-01',null],['2020-01-01T00:00:00Z',null],[90,null]]) {
 test(`DOB ${dob}: ${expected}`, () => {
   const age = ageFields(dob, asOf);
   assert.equal(age.age_years, expected); assert.equal(age.age, expected);
   assert.equal(age.age_unit, 'years'); assert.equal(age.age_contract_version, 2); assert.equal(age.age_as_of, asOf);
 });
}
test('leap birthday becomes completed on March 1 in non-leap years', () => {
 assert.equal(ageFields('2020-02-29','2025-02-28').age_years,4);
 assert.equal(ageFields('2020-02-29','2025-03-01').age_years,5);
 assert.equal(ageFields('2020-02-29','2024-02-29').age_years,4);
});
test('Lima calendar before and after local midnight', () => {
 assert.equal(limaDate(new Date('2026-10-18T04:59:59Z')),'2026-10-17');
 assert.equal(limaDate(new Date('2026-10-18T05:00:00Z')),'2026-10-18');
});
test('legacy months never interpreted as years; registration ignores legacy edad', () => {
 const result = registrationAge({fechaNacimiento:'2019-04-17', edad:90},asOf);
 assert.equal(result.fields.age_years,7); assert.equal(result.months,90);
 assert.equal(ageFields(undefined,asOf).age_years,null);
 assert.equal(completedMonths('2026-10-17',asOf),0);
});
test('v2 registration requires coherent years, unit and current date', () => {
 const body={fechaNacimiento:'2026-10-17',age_contract_version:2,age_unit:'years',age_years:0,age_as_of:asOf};
 assert.equal(registrationAge(body,asOf).fields.age_years,0);
 for(const patch of [{age_years:90},{age_years:'0'},{age_unit:'months'},{age_as_of:'2026-10-16'},{age_contract_version:1},{fechaNacimiento:null}]) assert.ok(registrationAge({...body,...patch},asOf).error);
});
test('minimum inclusive and maximum exclusive, unknown never zero', () => {
 assert.equal(inAgeRange(0,0,1),true);assert.equal(inAgeRange(4,4,8),true);assert.equal(inAgeRange(8,4,8),false);assert.equal(inAgeRange(null,0,8),false);
});
