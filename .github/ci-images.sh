#!/usr/bin/env bash
# Hosted runners sometimes fail Docker Hub authentication even for public
# images. Keep testing current tags first. Only use a mirror with a digest
# matched to the official image. Refresh these when changing CI base tags.
set -euo pipefail

for image in "$@"; do
  case "$image" in
    postgres:17-alpine) digest=af0fdbc877fc571fd90e131fc083cd84b6ab35e2123a34192592c016cffb8428 ;;
    alpine:3.22) digest=49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f ;;
    node:20-trixie) digest=26dbaa01b7b1e98d004d4b5bdc9502dedd0c8051dc7ae25dfc9fdfa5ee5c5065 ;;
    ubuntu:24.04) digest=b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18 ;;
    golang:1.25-alpine) digest=1ae0735f00daffa3aaf1363a5184c0d2dc55c78e3db4ec70241cdac97bf84b59 ;;
    golang:1.26-alpine) digest=d34389256c71ba781b9caf896befc399bc5327885fe91de8d3edf449a6c04b2c ;;
    *) echo "Unknown CI image: $image" >&2; exit 1 ;;
  esac
  if docker pull --quiet "$image"; then
    continue
  fi
  echo "::warning::Docker Hub pull failed for $image. Using its verified mirror digest."
  mirror="mirror.gcr.io/library/$image@sha256:$digest"
  docker pull --quiet "$mirror"
  docker tag "$mirror" "$image"
done
