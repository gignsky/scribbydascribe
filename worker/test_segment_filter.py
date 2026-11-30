"""Unit tests for the drop rule, with no model. Run from the repo root:

    python3 -m unittest discover -s worker -t worker

`npm test` runs this through test/worker.test.js, and so does the Nix
package's checkPhase.
"""

import unittest

from segment_filter import drop_reason, is_hallucination, normalise


class Normalise(unittest.TestCase):
    def test_case_and_trailing_punctuation(self):
        self.assertEqual(normalise("  Thank you.  "), "thank you")
        self.assertEqual(normalise("Thanks for watching!"), "thanks for watching")
        self.assertEqual(normalise("Mm-hmm..."), "mm-hmm")
        self.assertEqual(normalise('"You"'), "you")
        self.assertEqual(normalise("Bye.  "), "bye")
        self.assertEqual(normalise(None), "")

    def test_inner_whitespace(self):
        self.assertEqual(normalise("Thank   you\n"), "thank you")


class Hallucinations(unittest.TestCase):
    def test_the_stock_phrases(self):
        for text in ["Thank you.", "THANK YOU", "Thanks for watching!", "You", "you.", "Mm-hmm", "Bye.", "Bye-bye."]:
            self.assertTrue(is_hallucination(text), text)

    def test_subtitle_credits(self):
        for text in [
            "Subtitles by the Amara.org community",
            "Subtitled by Someone",
            "Transcribed by ESO, translated by —",
            "Captions by CaptionCo.",
            "www.amara.org",
        ]:
            self.assertTrue(is_hallucination(text), text)

    def test_real_speech(self):
        for text in ["Thank you for the budget figures, Ferren.", "You have not paid the ferryman.", "Lilu rolls a twenty.", "Bye for now, I will be back after dinner."]:
            self.assertFalse(is_hallucination(text), text)


class DropRule(unittest.TestCase):
    def test_no_speech_alone_drops(self):
        self.assertIsNotNone(drop_reason("The ferryman is waiting.", no_speech_prob=0.7, avg_logprob=-0.2, clip_ms=4000))

    def test_doubtful_real_words_are_kept(self):
        # Low confidence on real words is not a reason: that is just mumbling.
        self.assertIsNone(drop_reason("The ferryman is waiting.", no_speech_prob=0.1, avg_logprob=-1.5, clip_ms=4000))

    def test_doubtful_stock_phrase_drops(self):
        self.assertIn("avg_logprob", drop_reason("Thank you.", no_speech_prob=0.1, avg_logprob=-1.2, clip_ms=4000))

    def test_confident_stock_phrase_on_a_long_clip_is_kept(self):
        # Someone really said thank you, over two seconds of audio.
        self.assertIsNone(drop_reason("Thank you.", no_speech_prob=0.1, avg_logprob=-0.3, clip_ms=2500))

    def test_stock_phrase_on_a_short_clip_drops(self):
        self.assertIn("ms clip", drop_reason("Thank you.", no_speech_prob=0.1, avg_logprob=-0.3, clip_ms=900))
        self.assertIn("ms clip", drop_reason("You", no_speech_prob=0.1, avg_logprob=-0.3, clip_ms=1499))
        self.assertIsNone(drop_reason("Mm-hmm", no_speech_prob=0.1, avg_logprob=-0.3, clip_ms=1500))

    def test_unknown_clip_length_skips_the_length_rule(self):
        self.assertIsNone(drop_reason("Thank you.", no_speech_prob=0.1, avg_logprob=-0.3, clip_ms=None))

    def test_thresholds_are_parameters(self):
        self.assertIsNone(drop_reason("Hello.", 0.7, -0.2, 4000, max_no_speech=0.9))
        self.assertIsNotNone(drop_reason("Thank you.", 0.1, -0.5, 4000, min_logprob=-0.4))
        self.assertIsNotNone(drop_reason("Thank you.", 0.1, -0.1, 2500, min_phrase_ms=3000))

    def test_the_old_rule_is_strictly_looser(self):
        # Before: dropped only when both failed. Everything it dropped still is.
        self.assertIsNotNone(drop_reason("whatever", 0.7, -1.5, 4000))

    def test_empty_text_drops(self):
        self.assertEqual(drop_reason("   ", 0.0, 0.0, 4000), "empty")


if __name__ == "__main__":
    unittest.main()
