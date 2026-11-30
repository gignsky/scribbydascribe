{
  dockerTools,
  cacert,
  tzdata,
  scribbydascribe,
}:
# OCI image for spacedock's podman: `podman load < result`, tagged
# scribbydascribe:<version> (the version in package.json, via the package).
# Sessions and the downloaded Whisper model live on the /data volume so they survive image upgrades.
dockerTools.buildLayeredImage {
  name = "scribbydascribe";
  # Tagged with the package version so `podman ps` shows which build is running;
  # consumers read the tag from `imageFile.imageTag` instead of hardcoding it.
  tag = scribbydascribe.version;
  contents = [
    scribbydascribe
    cacert
    tzdata
  ];
  extraCommands = ''
    mkdir -p data tmp
    chmod 1777 tmp
  '';
  config = {
    Entrypoint = [ "${scribbydascribe}/bin/scribbydascribe" ];
    Env = [
      "SSL_CERT_FILE=${cacert}/etc/ssl/certs/ca-bundle.crt"
      "SCRIBBYDASCRIBE_DATA_DIR=/data/sessions"
      "HF_HOME=/data/models"
      "TZ=America/New_York"
    ];
    Volumes."/data" = { };
    StopSignal = "SIGTERM";
  };
}
