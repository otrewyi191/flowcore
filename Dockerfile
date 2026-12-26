# build-image.ps1 stages only the two static binaries and an empty data directory.
FROM scratch
ARG TARGETARCH
ARG FLOWCORE_BUILD_REVISION
ARG FLOWCORE_BUILT_AT
COPY --chmod=0755 ${TARGETARCH}/flowcore /flowcore
COPY --chown=10001:10001 data/ /data/
USER 10001:10001
ENV FLOWCORE_DATA_DIR=/data FLOWCORE_BIND=0.0.0.0:8080
ENV FLOWCORE_BUILD_REVISION=$FLOWCORE_BUILD_REVISION FLOWCORE_BUILT_AT=$FLOWCORE_BUILT_AT
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD ["/flowcore", "healthcheck"]
ENTRYPOINT ["/flowcore"]
