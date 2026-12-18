#!/bin/sh
# detect.js + evaluate.js live in ../cronscan (the CLI); copy them here before a release.
set -e
cp ../cronscan/src/detect.js ../cronscan/src/evaluate.js src/
echo synced
