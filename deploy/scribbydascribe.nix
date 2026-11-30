# scribbydascribe: Discord voice-call recorder and per-speaker transcriber, run as
# a service on spacedock. Drop this file into `containers/services/` in
# .dotfiles and import it from `containers/services/default.nix`.
#
# The image comes from the `scribbydascribe` flake input (a
# `dockerTools.buildLayeredImage` tarball tagged with the package.json version), the same
# way avec-moi-app.nix does it.
#
# Before the first switch:
#   1. Add to nix-secrets/secrets.yaml (`just sops`) a key `scribbydascribe-env`
#      whose value is an env file:
#        DISCORD_TOKEN=<bot token>
#        DISCORD_GUILD_ID=<server id>   # optional: instant command registration
#      validateSopsFiles is on, so the build fails until the key exists.
#   2. Add the flake input in flake.nix:
#        scribbydascribe = {
#          url = "github:gignsky/scribbydascribe/master";
#          inputs.nixpkgs.follows = "nixpkgs";
#        };
#
# Session folders land in /var/lib/scribbydascribe/sessions; the Whisper model
# downloads once into /var/lib/scribbydascribe/models on first start, and the
# /scribe transpose speaker-embedding model the first time any server splits
# a shared mic.
{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:
let
  imageFile = inputs.scribbydascribe.packages.${pkgs.system}.default;
in
{
  sops.secrets.scribbydascribe-env = { };

  systemd.tmpfiles.rules = [ "d /var/lib/scribbydascribe 0750 root root -" ];

  virtualisation.oci-containers.containers.scribbydascribe = {
    inherit imageFile;
    image = "${imageFile.imageName}:${imageFile.imageTag}";
    autoStart = true;
    environmentFiles = [ config.sops.secrets.scribbydascribe-env.path ];
    environment = {
      TZ = "America/New_York";
      # spacedock's Polaris GPU has no CUDA, so Whisper runs on the CPU.
      # "small" keeps up with a lively call on a few cores; "medium" is more
      # accurate but roughly 3x slower. Sessions finish either way: clips that
      # arrive faster than they transcribe just queue.
      WHISPER_MODEL = "small";
      WHISPER_DEVICE = "cpu";
      WHISPER_COMPUTE_TYPE = "int8";
      WHISPER_LANGUAGE = "en";
      # House vocabulary: Whisper is primed, per clip, with the names of the
      # people in the call and a glossary of the server's own words (a bot
      # called Scribby, a campaign called Column & Coin), so it spells them
      # the house way. The glossary is a file on the host, one term per line
      # with `#` comments, read at the start of each recording:
      #   /var/lib/scribbydascribe/sessions/glossary/<server id>.md   one server
      #   /var/lib/scribbydascribe/sessions/glossary/default.md       any server without its own
      # (the README has an example). Words for every server can also go here:
      # SCRIBBYDASCRIBE_GLOSSARY = "Scribby, Ready Room";
      #
      # The hallucination sieve. A segment is dropped when Whisper's own
      # no_speech_prob is above WHISPER_MAX_NO_SPEECH (0.6), or when its text
      # is a stock Whisper invention ("Thank you.", "You", "Mm-hmm", subtitle
      # credits) and either its avg_logprob is under WHISPER_MIN_LOGPROB
      # (-1.0) or the clip is shorter than WHISPER_MIN_PHRASE_MS (1500). Each
      # drop is logged with its numbers at debug level, so to tune these from
      # `journalctl -u podman-scribbydascribe`, turn that on first:
      # WHISPER_LOG_LEVEL = "debug";
      # WHISPER_MAX_NO_SPEECH = "0.6";
      # WHISPER_MIN_LOGPROB = "-1.0";
      # WHISPER_MIN_PHRASE_MS = "1500";
      # How the call is told it is being recorded. The default, "speak", has
      # Scribby greet the call out loud (espeak-ng, in the image) on start
      # and once per joiner, with one text notice where /scribe start was
      # run; "text" posts a rate-limited line in the voice chat instead,
      # "both" does both, "none" only the start notice. The words and voice
      # can be set with SCRIBBYDASCRIBE_TTS_PHRASE / SCRIBBYDASCRIBE_TTS_VOICE
      # (see the README's Configuration table).
      SCRIBBYDASCRIBE_JOIN_NOTICE = "speak";
    };
    volumes = [ "/var/lib/scribbydascribe:/data" ];
    # Posting into a call (README, "Posting into a call"): the bot watches
    # <session>/inbox/ and posts the Markdown files dropped there. Today the
    # Ready Room guest mounts /var/lib/scribbydascribe/sessions read-only, so
    # it can read live.md but cannot post. For the Ready Room side (its own
    # roll in the ready-room repo) two things have to change there, not here:
    # the guest's mount of the sessions tree has to be writable, and its
    # writer has to be able to create files in each session's inbox/, which
    # the bot creates as root (it runs as root in its container, so root on
    # the host's volume) with mode 0755. So either the writer is root on that
    # mount, or inbox/ is made group-writable for a group the guest is in
    # (a setgid group on the sessions tree and a umask of 002 for the bot).
    # On stop the bot suspends any recording in progress and carries on with
    # it when it starts again (a `nix flake update scribbydascribe` + switch is a
    # restart), which takes a few seconds. With
    # SCRIBBYDASCRIBE_RESUME_AFTER_RESTART=false it instead finishes each one
    # (drains the transcription queue, writes the files, posts the
    # transcript) before exiting, so give it time rather than the default 10 s.
    extraOptions = [ "--stop-timeout=600" ];
  };

  systemd.services.podman-scribbydascribe.serviceConfig.TimeoutStopSec = lib.mkForce 660;
}
