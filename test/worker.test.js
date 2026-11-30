// The worker's drop rule is Python (worker/segment_filter.py), tested with
// unittest and no model; this runs those tests as part of `npm test`, and
// checks the worker's job handling without loading Whisper.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.SCRIBBYDASCRIBE_PYTHON || 'python3';
const havePython = spawnSync(python, ['--version']).status === 0;

test('worker/segment_filter.py passes its unit tests', { skip: !havePython && 'python3 missing' }, () => {
  const r = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'worker', '-t', 'worker'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
});

test('the worker turns a job vocabulary into initial_prompt and hotwords', { skip: !havePython && 'python3 missing' }, () => {
  // Stub faster_whisper so transcribe.py imports without the real thing.
  const script = `
import sys, types
fw = types.ModuleType("faster_whisper")
class WhisperModel:
    def transcribe(self, audio, hotwords=None, initial_prompt=None, **kw): pass
fw.WhisperModel = WhisperModel
sys.modules["faster_whisper"] = fw
sys.path.insert(0, "worker")
import transcribe
assert transcribe.HAS_HOTWORDS
assert transcribe.transcribe_options(None) == {}
assert transcribe.transcribe_options({"prompt": "", "hotwords": ""}) == {}
opts = transcribe.transcribe_options({"prompt": "In this call, Lilu talks about Scribby.", "hotwords": "Scribby, Lilu"})
assert opts == {"initial_prompt": "In this call, Lilu talks about Scribby.", "hotwords": "Scribby, Lilu"}, opts
transcribe.HAS_HOTWORDS = False
assert transcribe.transcribe_options({"prompt": "p", "hotwords": "h"}) == {"initial_prompt": "p"}
assert transcribe.MAX_NO_SPEECH == 0.55 and transcribe.MIN_LOGPROB == -0.9 and transcribe.MIN_PHRASE_MS == 2000
print("ok")
`;
  const r = spawnSync(python, ['-c', script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, WHISPER_MAX_NO_SPEECH: '0.55', WHISPER_MIN_LOGPROB: '-0.9', WHISPER_MIN_PHRASE_MS: '2000' },
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /ok/);
});
