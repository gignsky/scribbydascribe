#!/usr/bin/env python3
"""faster-whisper worker for scribbydascribe.

Reads one JSON job per line on stdin ({"id": n, "path": "clip.wav"}) and
writes one JSON result per line on stdout. The model is loaded once. Logs go
to stderr so stdout stays a clean protocol channel.
"""

import inspect
import json
import logging
import os
import sys

from faster_whisper import WhisperModel

from segment_filter import DEFAULT_MAX_NO_SPEECH, DEFAULT_MIN_LOGPROB, DEFAULT_MIN_PHRASE_MS, drop_reason

MODEL = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
COMPUTE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")
LANGUAGE = os.environ.get("WHISPER_LANGUAGE", "en") or None
TASK = os.environ.get("WHISPER_TASK", "transcribe")  # or "translate" (to English)
THREADS = int(os.environ.get("WHISPER_THREADS", "0") or 0)

# /scribe transpose (party mode): a voice embedding for clips whose speaker is
# a shared mic, so the bot can cluster them by voice. Loaded on first use
# only, so a server that never uses party mode never pays for it.
SPEAKER_MODEL = os.environ.get("WHISPER_SPEAKER_MODEL", "speechbrain/spkrec-ecapa-voxceleb")
SPEAKER_MODEL_DIR = os.environ.get("WHISPER_SPEAKER_MODEL_DIR", os.path.join(os.environ.get("HF_HOME", "/data/models"), "spkrec-ecapa-voxceleb"))
_classifier = None

# Segments Whisper itself doubts are dropped: these are where it invents
# "Thank you." or subtitle credits out of breath noise. See segment_filter.py
# for the rule; each drop is logged at debug level (WHISPER_LOG_LEVEL=debug)
# with its numbers, so these can be tuned from the journal.
MAX_NO_SPEECH = float(os.environ.get("WHISPER_MAX_NO_SPEECH") or DEFAULT_MAX_NO_SPEECH)
MIN_LOGPROB = float(os.environ.get("WHISPER_MIN_LOGPROB") or DEFAULT_MIN_LOGPROB)
MIN_PHRASE_MS = float(os.environ.get("WHISPER_MIN_PHRASE_MS") or DEFAULT_MIN_PHRASE_MS)

logging.basicConfig(
    stream=sys.stderr,
    level=(os.environ.get("WHISPER_LOG_LEVEL") or "info").upper(),
    format="[worker] %(message)s",
)
logger = logging.getLogger("worker")

# A clip's house vocabulary (the people in the call, the server's glossary)
# goes to Whisper as initial_prompt, and as hotwords where this faster-whisper
# has them (1.1+).
HAS_HOTWORDS = "hotwords" in inspect.signature(WhisperModel.transcribe).parameters


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def log(*args):
    logger.info(" ".join(str(a) for a in args))


def transcribe_options(vocabulary):
    """The per-clip keyword arguments for model.transcribe, from the job's
    `vocabulary` ({"prompt": sentence, "hotwords": "a, b"} or absent)."""
    opts = {}
    if not isinstance(vocabulary, dict):
        return opts
    prompt = (vocabulary.get("prompt") or "").strip()
    hotwords = (vocabulary.get("hotwords") or "").strip()
    if prompt:
        opts["initial_prompt"] = prompt
    if hotwords and HAS_HOTWORDS:
        opts["hotwords"] = hotwords
    return opts


def get_classifier():
    """Load the speaker-embedding model on first use (lazily: it is a sizeable
    download+load that most servers, not using party mode, never need)."""
    global _classifier
    if _classifier is None:
        log(f"loading speaker-embedding model {SPEAKER_MODEL}")
        from speechbrain.inference.speaker import EncoderClassifier

        _classifier = EncoderClassifier.from_hparams(source=SPEAKER_MODEL, savedir=SPEAKER_MODEL_DIR)
    return _classifier


def embed(path):
    """A voice embedding for one clip, as a plain list of floats."""
    classifier = get_classifier()
    signal = classifier.load_audio(path)
    vector = classifier.encode_batch(signal.unsqueeze(0)).squeeze()
    return [round(x, 5) for x in vector.tolist()]


def main():
    log(f"loading model {MODEL} ({DEVICE}/{COMPUTE})")
    model = WhisperModel(MODEL, device=DEVICE, compute_type=COMPUTE, cpu_threads=THREADS)
    log(
        f"drop rule: no_speech_prob > {MAX_NO_SPEECH}, or a stock phrase with avg_logprob < {MIN_LOGPROB} "
        f"or on a clip under {MIN_PHRASE_MS:.0f} ms; hotwords {'on' if HAS_HOTWORDS else 'unsupported'}"
    )
    emit({"ready": True, "model": MODEL, "device": DEVICE, "hotwords": HAS_HOTWORDS})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = json.loads(line)
        if job.get("embedOnly"):
            # Retroactive /scribe transpose: just the voice embedding, no ASR.
            try:
                emit({"id": job["id"], "embedding": embed(job["path"])})
            except Exception as e:
                log(f"job {job.get('id')} speaker embedding failed: {e}")
                emit({"id": job.get("id"), "error": str(e)})
            continue
        try:
            segments, info = model.transcribe(
                job["path"],
                language=LANGUAGE,
                task=TASK,
                beam_size=5,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 500},
                # Each clip is one speaker's turn; carrying context between
                # unrelated clips mostly spreads hallucinations. The house
                # vocabulary below is the only context it gets.
                condition_on_previous_text=False,
                **transcribe_options(job.get("vocabulary")),
            )
            out = []
            clip_ms = info.duration * 1000 if info.duration else job.get("durationMs")
            for s in segments:
                text = s.text.strip()
                why = drop_reason(
                    text,
                    s.no_speech_prob,
                    s.avg_logprob,
                    clip_ms,
                    max_no_speech=MAX_NO_SPEECH,
                    min_logprob=MIN_LOGPROB,
                    min_phrase_ms=MIN_PHRASE_MS,
                )
                if why:
                    logger.debug(
                        f"job {job.get('id')} dropped {text!r} ({why}; no_speech_prob={s.no_speech_prob:.3f} "
                        f"avg_logprob={s.avg_logprob:.3f} clip_ms={clip_ms if clip_ms is None else round(clip_ms)})"
                    )
                    continue
                out.append({"start": round(s.start, 3), "end": round(s.end, 3), "text": text})
            result = {"id": job["id"], "segments": out, "language": info.language}
            if job.get("embed"):
                try:
                    result["embedding"] = embed(job["path"])
                except Exception as e:
                    # /scribe transpose falls back to the Discord account alone.
                    log(f"job {job.get('id')} speaker embedding failed: {e}")
            emit(result)
        except Exception as e:  # keep serving; report the failure for this clip
            log(f"job {job.get('id')} failed: {e}")
            emit({"id": job.get("id"), "error": str(e)})


if __name__ == "__main__":
    try:
        main()
    except (BrokenPipeError, KeyboardInterrupt):
        # The bot went away; nothing left to answer.
        sys.exit(0)
