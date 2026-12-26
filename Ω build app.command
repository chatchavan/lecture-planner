#!/bin/bash
cd "$(dirname "$0")"

ARCH=arm64 npm run build:app

open ./build