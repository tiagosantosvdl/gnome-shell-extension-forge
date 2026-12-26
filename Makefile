# Identity of the build. The source holds the public one.
UUID_NAMESPACE = tiagosantosvdl.github.io
PACKAGE = gnome-shell-extension-forge-tiagosantosvdl
PROJECT_URL = https://github.com/tiagosantosvdl/gnome-shell-extension-forge
RELEASE_URL = $(PROJECT_URL)/releases/tag/
PACKAGE_FLAGS = --zip
UUID = forge@$(UUID_NAMESPACE)

# Write the identity of the build into the built files.
define SET_IDENTITY
find $(1) -type f \( -name '*.js' -o -name '*.json' -o -name '*.ui' -o -name '*.xml' \) -exec sed -i \
	-e 's|@tiagosantosvdl\.github\.io|@$(UUID_NAMESPACE)|g' \
	-e 's|https://github\.com/tiagosantosvdl/gnome-shell-extension-forge|$(PROJECT_URL)|g' {} +
glib-compile-schemas --strict $(1)/schemas
endef

INSTALL_PATH = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
MSGSRC = $(wildcard po/*.po)

.PHONY: all clean install schemas uninstall enable disable log debug patchcss release dist build test

all: build

dev: build debug install

prod: build install enable restart log

schemas: schemas/gschemas.compiled
	touch $@

schemas/gschemas.compiled: schemas/*.gschema.xml
	glib-compile-schemas schemas

patchcss:
	# TODO: add the script to update css tag when delivering theme.js

build: clean metadata.json schemas compilemsgs
	rm -rf temp
	mkdir -p temp
	cp metadata.json temp
	cp -r resources temp
	cp -r schemas temp
	cp -r config temp
	cp -r lib temp
	cp *.js temp
	cp *.css temp
	cp LICENSE NOTICE temp
	mkdir -p temp/locale
	for msg in $(MSGSRC:.po=.mo); do \
		msgf=temp/locale/`basename $$msg .mo`; \
		mkdir -p $$msgf; \
		mkdir -p $$msgf/LC_MESSAGES; \
		cp $$msg $$msgf/LC_MESSAGES/forge.mo; \
	done;
	$(call SET_IDENTITY,temp)

./po/%.mo: ./po/%.po
	msgfmt -c $< -o $@

debug:
	sed -i 's/export const production = true/export const production = false/' temp/lib/shared/settings.js
	#sed -i 's|1.*-alpha|4999|' temp/metadata.json

potfile: ./po/forge.pot

./po/forge.pot: ./prefs.js ./extension.js ./lib/**/*.js
	mkdir -p po
	xgettext --from-code=UTF-8 --output=po/forge.pot --package-name "Forge" ./prefs.js ./extension.js ./lib/**/*.js

compilemsgs: potfile $(MSGSRC:.po=.mo)
	for msg in $(MSGSRC); do \
		msgmerge -U $$msg ./po/forge.pot; \
	done;

clean:
	rm -rf temp schemas/gschemas.compiled

enable:
	gnome-extensions enable "$(UUID)"

disable:
	gnome-extensions disable "$(UUID)" || echo "Nothing to disable"

install:
	mkdir -p $(INSTALL_PATH)
	cp -r temp/* $(INSTALL_PATH)

uninstall:
	rm -rf $(INSTALL_PATH)

# Deletes your Forge window rules and stylesheet. Disable Forge first: it writes there when it stops
purge:
	rm -rf "$(or $(XDG_CONFIG_HOME),$(HOME)/.config)/forge"

# Debian package and checksums in dist/, without installing.
dist: release

release: build
	python3 scripts/package-release.py --build-dir temp --uuid $(UUID) --package $(PACKAGE) \
		--url $(PROJECT_URL) --release-url $(RELEASE_URL) $(PACKAGE_FLAGS)

# At most 1 GB per process and 5 minutes; tests/js_test.py has its own, shorter limit.
test:
	prlimit --data=1073741824 timeout --kill-after=10 300 python3 -B -m unittest discover -s tests -p '*test.py'

restart:
	if bash -c 'xprop -root &> /dev/null'; then \
		killall -HUP gnome-shell; \
	else \
		gnome-session-quit --logout; \
	fi

horizontal-line:
	@printf '%.s─' $$(seq 1 $$(tput cols)) && echo || true # Prints a line of dashes #

log: GNOME_SHELL_CMD=$(shell command -v gnome-shell)
log: horizontal-line
	@echo 'HINT: type [Ctrl]+[C] to return to the prompt.'
	journalctl --user --follow --output=short-iso --lines=10 --since='10 seconds ago' --grep 'warning|g_variant' "$(GNOME_SHELL_CMD)"

journal:
	journalctl -b 0 -r --since "1 hour ago"

test-nested: horizontal-line
	env GNOME_SHELL_SLOWDOWN_FACTOR=2 \
		MUTTER_DEBUG_DUMMY_MODE_SPECS=1500x1000 \
		MUTTER_DEBUG_DUMMY_MONITOR_SCALES=1 \
		GDK_BACKEND=wayland \
		WAYLAND_DISPLAY=wayland-forge \
		dbus-run-session -- gnome-shell --nested --wayland --wayland-display=wayland-forge

# Usage: 
#   make test-open &
#   make test-open CMD=gnome-text-editor
#   make test-open CMD=gnome-terminal ARGS='--app-id app.x'
#   make test-open CMD=gnome-gnome-www-browser
#   make test-open CMD=firefox ARGS='--safe-mode' ENVVARS='MOZ_DBUS_REMOTE=1 MOZ_ENABLE_WAYLAND=1'
#
test-open: CMD=gnome-text-editor
test-open:
	GDK_BACKEND=wayland WAYLAND_DISPLAY=wayland-forge $(ENVVARS) $(CMD) $(ARGS)&

# When developing locally: installs for your user and opens a nested session
test-session: disable uninstall clean build debug install enable test-nested

# X-Window testing need gnome-shell restart
test-x: disable uninstall build debug install enable restart log

format:
	npm run format

lint:
	npm run lint

check:
	npx prettier --check "./**/*.{js,jsx,ts,tsx,json}"

# Settings of a checkout that builds with another identity. Last, so that they win and
# the default target stays the same.
-include .gitlab/internal.mk
