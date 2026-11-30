import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_NICKNAME, SUFFIX, isRecordingNick, plainName, recordingNick, restoreNick, wearRecordingNick } from '../src/nickname.js';

/** A guild member as discord.js shows the bot itself, remembering every setNickname. */
function member({ nickname = null, username = 'Scribby', fail = null } = {}) {
  return {
    nickname,
    user: { username, displayName: username },
    calls: [],
    get displayName() {
      return this.nickname ?? this.user.displayName ?? this.user.username;
    },
    async setNickname(nick, reason) {
      if (fail) throw fail;
      this.calls.push([nick, reason]);
      this.nickname = nick;
    },
  };
}

test('the recording nickname is the name plus (recording), within Discord\'s limit', () => {
  assert.equal(recordingNick('Scribby'), 'Scribby (recording)');
  assert.equal(recordingNick('Scribby (recording)'), 'Scribby (recording)', 'never doubled');
  const long = recordingNick('Scribby the Scribe of the Gilded Table');
  assert.equal(long.length, MAX_NICKNAME);
  assert.ok(long.endsWith(SUFFIX));
  assert.equal(isRecordingNick('Quill (recording)'), true);
  assert.equal(isRecordingNick('Quill'), false);
  assert.equal(isRecordingNick(null), false);
  assert.equal(plainName('Quill (recording)'), 'Quill');
  assert.equal(plainName('Quill'), 'Quill');
});

test('on start the nickname goes on, and on stop the old one comes back', async () => {
  const plain = member();
  assert.equal(await wearRecordingNick(plain), null, 'had no nickname');
  assert.deepEqual(plain.calls, [['Scribby (recording)', 'recording']]);
  assert.equal(await restoreNick(plain, null), true);
  assert.equal(plain.nickname, null);

  const named = member({ nickname: 'Quill' });
  assert.equal(await wearRecordingNick(named), 'Quill');
  assert.equal(named.nickname, 'Quill (recording)');
  await restoreNick(named, 'Quill');
  assert.equal(named.nickname, 'Quill');
  assert.equal(named.calls.length, 2);
});

test('after a restart the nickname is already on: kept, and the name under it is what comes back', async () => {
  const kept = member({ nickname: 'Quill (recording)' });
  assert.equal(await wearRecordingNick(kept), 'Quill');
  assert.deepEqual(kept.calls, [], 'nothing to change');

  const own = member({ nickname: 'Scribby (recording)' });
  assert.equal(await wearRecordingNick(own), null, 'the username under it means no nickname');
  assert.equal(await restoreNick(own, undefined), true);
  assert.equal(own.nickname, null);

  const crashed = member({ nickname: 'Quill (recording)' });
  assert.equal(await restoreNick(crashed, undefined), true, 'the previous one was never known');
  assert.equal(crashed.nickname, 'Quill');
});

test('a nickname that is not the recording one is left alone when the previous is unknown', async () => {
  const changed = member({ nickname: 'Renamed by an admin' });
  assert.equal(await restoreNick(changed, undefined), false);
  assert.deepEqual(changed.calls, []);
  assert.equal(await restoreNick(member({ nickname: 'Quill' }), 'Quill'), false, 'already as it should be');
});

test('a missing Change Nickname permission is the caller\'s to log, not a crash', async () => {
  const denied = member({ fail: new Error('Missing Permissions') });
  await assert.rejects(wearRecordingNick(denied), /Missing Permissions/);
  await assert.rejects(restoreNick(member({ nickname: 'Scribby (recording)', fail: new Error('Missing Permissions') }), null), /Missing Permissions/);
});
