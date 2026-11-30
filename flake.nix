{
  description = "scribbydascribe: Discord voice-call recorder and per-speaker transcriber";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: rec {
        scribbydascribe = pkgs.callPackage ./nix/package.nix { };
        # The OCI image is the default, matching the fleet's container payloads.
        image = pkgs.callPackage ./nix/image.nix { inherit scribbydascribe; };
        default = image;
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_22
            pkgs.ffmpeg-headless
            pkgs.espeak-ng
            self.packages.${pkgs.system}.scribbydascribe.passthru.python
          ];
          shellHook = ''
            # A host LD_LIBRARY_PATH (e.g. a newer alsa-lib from the desktop
            # session) makes this shell's ffmpeg fail to load against its own
            # glibc, which fails the track tests and the roll-flow gates.
            unset LD_LIBRARY_PATH

            # Shown under `nix develop --command` too, since `nd` is
            # `nix develop -c nu`. It goes to stderr, out of any command's
            # stdout.
            {
              cat <<'EOF'
            scribbydascribe dev shell. Work follows roll-flow (see CLAUDE.md):

              master   <- release spacedock deploys; only `rf promote` moves it
              rolling  <- integration;               only `rf graduate` moves it
              roll/N-MMDD-slug <- your work:         `rf create <slug>`

              rf status            where am I, which rolls exist
              rf create <slug>     start a roll off master (never commit to master/rolling)
              rf integrate <br>    bring a side branch into the current roll
              rf verify            run this branch's gates (.roll-flow.toml)
              rf graduate          roll -> rolling
              rf promote           rolling -> master (needs package.json bumped)

              npm ci && npm test   install, then test (incl. the Whisper round trip)
              nix build .#scribbydascribe / nix build    the program / the OCI image
            EOF
              command -v rf >/dev/null || echo "  (rf is not on PATH: install roll-flow first)"
            } >&2
          '';
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
