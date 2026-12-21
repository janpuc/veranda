.PHONY: all web embed extension build test clean dev

all: build extension

web:
	cd web && npm ci --no-audit --no-fund && npm run build

embed: web
	rm -rf internal/webassets/dist
	mkdir -p internal/webassets/dist
	cp -r web/dist/* internal/webassets/dist/

extension: web
	node extension/build.mjs

build: embed
	CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o bin/veranda ./cmd/veranda

test:
	CGO_ENABLED=0 go test -v ./...

dev:
	VERANDA_AUTH_DISABLED=true VERANDA_K8S_DISABLED=true VERANDA_DATA_DIR=./data go run ./cmd/veranda

clean:
	rm -rf bin web/dist extension/dist extension/chromium extension/firefox internal/webassets/dist
