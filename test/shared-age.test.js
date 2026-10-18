const test=require('node:test');
const assert=require('node:assert/strict');
const {ageFields,inAgeRange,limaDate,registrationAge}=require('../utils/age');
for(const fixture of require('./age-fixtures.json').cases) test(fixture.name,()=>{
 const actual=ageFields(fixture.date_of_birth,fixture.as_of).age_years;
 assert.equal(actual,fixture.expected_age_years);
 assert.equal(inAgeRange(actual,3,8),fixture.eligible_3_to_under_8);
});
test('UTC evening and date validation cannot override Lima reference',()=>{
 assert.equal(limaDate(new Date('2026-10-17T23:45:00Z')),'2026-10-17');
 const body={fechaNacimiento:'2020-10-17',age_contract_version:2,age_unit:'years',age_years:6};
 for(const value of [null,'6',6.5,true,NaN]) assert.ok(registrationAge({...body,age_years:value},'2026-10-17').error);
 assert.ok(registrationAge({...body,age_as_of:'2026-10-18'},'2026-10-17').error);
});
