.PHONY: bun-check bun-install install fonts css css-watch dev build start test test-unit test-integration test-e2e lint format clean db-reset deploy provision install-systemd-unit install-sudoers install-cron

# One Bun version everywhere: dev machines, CI and the LXC (ADR-0041).
# .bun-version is the single source; CI reads it via setup-bun, and
# @types/bun in package.json is pinned to the same version.
BUN_VERSION = $(shell cat .bun-version)

bun-check:
	@actual=$$(bun --version); \
	if [ "$$actual" != "$(BUN_VERSION)" ]; then \
		echo "Bun $$actual is installed, but .bun-version pins $(BUN_VERSION). Run: make bun-install"; exit 1; \
	fi
	@grep -q '"@types/bun": "$(BUN_VERSION)"' package.json || { \
		echo "@types/bun in package.json doesn't match .bun-version ($(BUN_VERSION)). Run: bun add -d --exact @types/bun@$(BUN_VERSION)"; exit 1; }

# Installs the pinned Bun. As root (on the LXC), also copies it to
# /usr/local/bin, because the service user can't traverse /root
# (docs/deployment.md, wrinkle 3). `install` replaces the file rather than
# writing into it, so this works while the service is running (cp fails with
# "Text file busy"); the running process keeps the old binary until restart.
# bunx is a symlink to bun, as the official installer makes it.
bun-install:
	curl -fsSL https://bun.sh/install | bash -s "bun-v$(BUN_VERSION)"
	@if [ "$$(id -u)" = "0" ]; then \
		install -m 755 /root/.bun/bin/bun /usr/local/bin/bun && \
		ln -sf bun /usr/local/bin/bunx && \
		echo "Installed bun (and the bunx symlink) in /usr/local/bin"; \
	fi

install: bun-check
	bun install

# Fonts are self-hosted from the @fontsource* npm packages (see ADR-0038).
# `make fonts` copies the woff2 files referenced by input.css into public/fonts/
# so they're served by the static plugin at /static/fonts/*.woff2 (ADR-0040).
FONT_FILES = \
	public/fonts/monoton-latin-400-normal.woff2 \
	public/fonts/major-mono-display-latin-400-normal.woff2 \
	public/fonts/outfit-latin-wght-normal.woff2 \
	public/fonts/outfit-latin-ext-wght-normal.woff2 \
	public/fonts/jetbrains-mono-latin-wght-normal.woff2 \
	public/fonts/jetbrains-mono-latin-ext-wght-normal.woff2

fonts: $(FONT_FILES)

public/fonts:
	mkdir -p public/fonts

public/fonts/monoton-%.woff2: node_modules/@fontsource/monoton/files/monoton-%.woff2 | public/fonts
	cp $< $@
public/fonts/major-mono-display-%.woff2: node_modules/@fontsource/major-mono-display/files/major-mono-display-%.woff2 | public/fonts
	cp $< $@
public/fonts/outfit-%.woff2: node_modules/@fontsource-variable/outfit/files/outfit-%.woff2 | public/fonts
	cp $< $@
public/fonts/jetbrains-mono-%.woff2: node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-%.woff2 | public/fonts
	cp $< $@

css: fonts
	bunx @tailwindcss/cli -i src/styles/input.css -o public/styles.css --minify

css-watch: fonts
	bunx @tailwindcss/cli -i src/styles/input.css -o public/styles.css --watch

dev: bun-check
	$(MAKE) css-watch & bun --watch src/index.tsx

build: css

start: build
	bun src/index.tsx

test: test-unit test-integration

test-unit:
	bun test tests/unit/

test-integration:
	bun test tests/integration/

test-e2e:
	bunx playwright test

lint:
	bunx tsc --noEmit
	bunx xss-scan
	bunx prettier --check .

format:
	bunx prettier --write .

clean:
	rm -f public/styles.css
	rm -rf public/fonts
	rm -f data/*.db
	rm -f /tmp/pm-e2e-*.db
	rm -rf test-results/

db-reset:
	rm -f data/*.db data/*.db-wal data/*.db-shm

# bun-check runs after the pull so it reads the freshly pulled .bun-version:
# a deploy that bumps Bun stops here until the LXC is upgraded.
deploy:
	git pull
	$(MAKE) bun-check
	bun install
	$(MAKE) build
	sudo systemctl restart pocket-money

provision: install-systemd-unit install-sudoers install-cron
	@echo "Provisioning complete. Start the service with: systemctl start pocket-money"

install-systemd-unit:
	@[ "$$(id -u)" = "0" ] || { echo "install-systemd-unit must be run as root (try: sudo make install-systemd-unit)"; exit 1; }
	install -m 644 scripts/pocket-money.service /etc/systemd/system/pocket-money.service
	systemctl daemon-reload
	systemctl enable pocket-money
	@echo "Installed /etc/systemd/system/pocket-money.service and enabled (not started)"

install-sudoers:
	@[ "$$(id -u)" = "0" ] || { echo "install-sudoers must be run as root (try: sudo make install-sudoers)"; exit 1; }
	install -m 440 scripts/deploy.sudoers /etc/sudoers.d/pocket-money-deploy
	visudo -c
	@echo "Installed /etc/sudoers.d/pocket-money-deploy"

install-cron:
	@[ "$$(id -u)" = "0" ] || { echo "install-cron must be run as root (try: sudo make install-cron)"; exit 1; }
	install -m 644 scripts/backup.cron /etc/cron.d/pocket-money-backup
	@echo "Installed /etc/cron.d/pocket-money-backup (cron picks it up within a minute)"
