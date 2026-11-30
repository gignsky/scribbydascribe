"""Which Whisper segments to drop, as a pure function.

Whisper invents words out of breath noise and silence: "Thank you.", "You",
"Mm-hmm", subtitle credits. Clips are already cut at pauses and gated by
VAD, so what reaches here is mostly speech; this is the last sieve, and it is
tuned from the journal (see `drop_reason` and the WHISPER_* thresholds the
worker reads). No model here, so it can be tested on its own.
"""

import re

# Whisper's own doubt about a segment, as it reports it.
DEFAULT_MAX_NO_SPEECH = 0.6  # no_speech_prob above this: drop
DEFAULT_MIN_LOGPROB = -1.0  # avg_logprob below this, and a stock phrase: drop
# A stock phrase on a clip shorter than this (ms) is noise, however sure
# Whisper sounds: nobody says "Thanks for watching!" in a second of breath.
DEFAULT_MIN_PHRASE_MS = 1500

# What Whisper says when it hears nothing, learned from subtitled video.
# Compared after normalise(): lower case, trailing punctuation gone.
HALLUCINATIONS = frozenset(
    {
        "thank you",
        "thank you very much",
        "thanks for watching",
        "thank you for watching",
        "thanks for listening",
        "thank you for listening",
        "you",
        "mm-hmm",
        "mm hmm",
        "mmhmm",
        "bye",
        "goodbye",
        "bye bye",
        "bye-bye",
        "the end",
        "please subscribe",
        "like and subscribe",
        "subscribe to my channel",
        "see you in the next video",
        "see you next time",
    }
)

# Subtitle credits: "Subtitles by the Amara.org community", "Transcribed by
# ...", "Translated by ...", "Captions by ...", in any case.
_CREDITS = re.compile(r"^(subtitles?|subtitled|captions?|captioned|transcribed|transcription|translated|translation)\s+by\b|amara\.org", re.IGNORECASE)

_TRAILING = re.compile(r"[\s.!?,;:…\-–—\"'`*]+$")
_LEADING = re.compile(r"^[\s.!?,;:…\-–—\"'`*]+")


def normalise(text):
    """Lower case, surrounding punctuation and whitespace gone, inner runs of
    whitespace collapsed; what the hallucination list is matched against."""
    text = _LEADING.sub("", _TRAILING.sub("", text or ""))
    return re.sub(r"\s+", " ", text).strip().lower()


def is_hallucination(text):
    """Whether the text, normalised, is one of Whisper's stock inventions."""
    norm = normalise(text)
    if not norm:
        return True
    return norm in HALLUCINATIONS or bool(_CREDITS.search(norm))


def drop_reason(
    text,
    no_speech_prob,
    avg_logprob,
    clip_ms=None,
    max_no_speech=DEFAULT_MAX_NO_SPEECH,
    min_logprob=DEFAULT_MIN_LOGPROB,
    min_phrase_ms=DEFAULT_MIN_PHRASE_MS,
):
    """Why a segment should be dropped, or None to keep it.

    Dropped when Whisper itself thinks there was no speech; when it is unsure
    of the words and they are a stock phrase; or when they are a stock phrase
    on a clip too short to have really held one. `clip_ms` is the whole
    clip's length (None when unknown: the length rule is then skipped).
    """
    if not (text or "").strip():
        return "empty"
    if no_speech_prob is not None and no_speech_prob > max_no_speech:
        return f"no_speech_prob {no_speech_prob:.2f} > {max_no_speech}"
    if not is_hallucination(text):
        return None
    if avg_logprob is not None and avg_logprob < min_logprob:
        return f"stock phrase with avg_logprob {avg_logprob:.2f} < {min_logprob}"
    if clip_ms is not None and clip_ms < min_phrase_ms:
        return f"stock phrase on a {clip_ms:.0f} ms clip (< {min_phrase_ms} ms)"
    return None
