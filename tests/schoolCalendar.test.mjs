import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isSchoolTitle, calendarImportMembers, calendarImportFingerprintFields, membersAfterTitleChange } from '../src/schoolCalendar.ts';

test('school prefix selects all three, only at the start, allowing whitespace', () => {
  for (const title of ['[안민초] 개학', '  [안민초] 운동회', '\t[안민초]']) {
    assert.equal(isSchoolTitle(title), true);
    assert.deepEqual(calendarImportMembers(title), ['me', 'wife', 'son']);
  }
  for (const title of ['', '안민초 개학', '문의 [안민초]', '[가족] 여행']) {
    assert.equal(isSchoolTitle(title), false);
    assert.deepEqual(calendarImportMembers(title), ['me']);
  }
});

test('existing school events change fingerprint without changing ID or title', () => {
  const title = '[안민초] 겨울방학';
  const fields = [title, '2027-01-05T00:00', '2027-01-06T00:00', 'true', '', ''].join('\u001f');
  const digest = x => createHash('sha256').update(x).digest('hex').slice(0, 40);
  const id = 'gcal_' + digest(fields);
  const fingerprint = digest(calendarImportFingerprintFields(fields, title));
  assert.notEqual(fingerprint, digest(fields));
  assert.equal(id, 'gcal_' + digest(fields));
  assert.equal(calendarImportFingerprintFields(fields, title), fields + '\u001fmemberIds=me,wife,son');
  assert.equal(calendarImportFingerprintFields(fields, '여행'), fields);
  assert.equal(title, '[안민초] 겨울방학');
});

test('manual editor defaults all three on entering the prefix and permits later selection', () => {
  assert.deepEqual(membersAfterTitleChange('', '[안민초] 개학', ['wife']), ['me', 'wife', 'son']);
  assert.deepEqual(membersAfterTitleChange('[안민초] 개학', '[안민초] 입학', ['son']), ['son']);
  assert.deepEqual(membersAfterTitleChange('', '일반 일정', ['wife']), ['wife']);
});
