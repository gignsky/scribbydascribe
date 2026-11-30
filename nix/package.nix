{
  lib,
  buildNpmPackage,
  importNpmLock,
  nodejs_22,
  python3,
  ffmpeg-headless,
  espeak-ng,
  makeWrapper,
  autoPatchelfHook,
  stdenv,
}:
let
  # speechbrain (a speaker-embedding model, for /scribe transpose's party
  # mode) is loaded lazily and only on the first clip that needs it, so a
  # server that never splits a mic never pays for it at startup.
  python = python3.withPackages (ps: [ ps.faster-whisper ps.speechbrain ]);
  root = ../.;
in
buildNpmPackage {
  pname = "scribbydascribe";
  # rf (roll-flow) owns the version in package.json; follow it.
  version = (lib.importJSON ../package.json).version;

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../CHANGELOG.md
      ../src
      ../worker
      ../test
    ];
  };

  nodejs = nodejs_22;
  # Dependencies come straight from package-lock.json (each entry's resolved
  # URL and integrity hash), so there is no npmDepsHash to recompute. A fixed
  # hash would also break on every roll-flow version write, since rf rewrites
  # the lockfile's root version on create, graduate and promote.
  npmDeps = importNpmLock {
    npmRoot = lib.fileset.toSource {
      inherit root;
      fileset = lib.fileset.unions [
        ../package.json
        ../package-lock.json
      ];
    };
  };
  npmConfigHook = importNpmLock.npmConfigHook;
  dontNpmBuild = true;

  # @snazzah/davey (Discord's DAVE end-to-end encryption) ships a prebuilt
  # native module that wants libgcc_s.
  nativeBuildInputs = [
    makeWrapper
    autoPatchelfHook
  ];
  buildInputs = [ stdenv.cc.cc.lib ];

  # Unit tests. The speech round trip needs to download a Whisper model, which
  # the build sandbox cannot, so it is left to `npm test` in the dev shell.
  doCheck = true;
  # python runs the worker's own unit tests (worker/test_*.py) via test/worker.test.js.
  nativeCheckInputs = [ ffmpeg-headless python ];
  checkPhase = ''
    runHook preCheck
    export SCRIBBYDASCRIBE_SKIP_E2E=1
    # A test that hangs (it has happened in this sandbox) fails by name after 5 min and the runner still exits.
    node --test --test-timeout=300000 --test-force-exit test/*.test.js
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/scribbydascribe $out/bin
    # CHANGELOG.md goes along: /scribe changelog reads it from beside package.json.
    cp -r package.json CHANGELOG.md src worker node_modules $out/lib/scribbydascribe/
    makeWrapper ${nodejs_22}/bin/node $out/bin/scribbydascribe \
      --add-flags $out/lib/scribbydascribe/src/index.js \
      --set-default SCRIBBYDASCRIBE_PYTHON ${python}/bin/python3 \
      --set-default SCRIBBYDASCRIBE_FFMPEG ${ffmpeg-headless}/bin/ffmpeg \
      --set-default SCRIBBYDASCRIBE_ESPEAK ${espeak-ng}/bin/espeak-ng
    # scribby-live: the same program without Discord, for a local microphone.
    # It records through parecord or pw-record from the host's PATH.
    makeWrapper ${nodejs_22}/bin/node $out/bin/scribby-live \
      --add-flags $out/lib/scribbydascribe/src/cli.js \
      --set-default SCRIBBYDASCRIBE_PYTHON ${python}/bin/python3
    runHook postInstall
  '';

  passthru = { inherit python; };

  meta = {
    description = "Discord bot that records a voice call and writes a per-speaker, timestamped transcript";
    mainProgram = "scribbydascribe";
    platforms = lib.platforms.linux;
  };
}
