#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
project_dir=$(CDPATH= cd -- "$script_dir/.." && pwd -P)
case $project_dir in
    *\\*) echo "The project path must not contain backslashes (TypeScript cannot resolve it)." >&2; exit 1 ;;
esac
proxy="$project_dir/proxy.ts"
copied=false
typecheck_config=
unit_file=

cleanup() {
    if [ -n "$typecheck_config" ]; then rm -f -- "$typecheck_config"; fi
    if [ -n "$unit_file" ]; then rm -f -- "$unit_file"; fi
    if [ "$copied" = true ]; then
        printf '\033[31mConfigure ./proxy.ts before starting the service.\033[0m\n' >&2
    fi
}
trap cleanup EXIT

if [ "$(uname -s)" != Linux ] || ! command -v systemctl >/dev/null 2>&1; then
    echo "This installer requires Linux with systemd." >&2
    exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
    echo "Bun is required; install it and make sure it is in PATH." >&2
    exit 1
fi
bun_path=$(command -v bun)
case $bun_path in
    /*) ;;
    *) echo "Bun must be available at an absolute path in PATH." >&2; exit 1 ;;
esac
if [ ! -f "$project_dir/node_modules/typescript/bin/tsc" ]; then
    echo "TypeScript is missing; run 'bun install' in the project directory first." >&2
    exit 1
fi

service_user=${SUDO_USER:-$(id -un)}
if ! id "$service_user" >/dev/null 2>&1; then
    echo "Cannot find service user: $service_user" >&2
    exit 1
fi

if [ ! -e "$proxy" ]; then
    cp -n -- "$project_dir/src/index.ts" "$proxy"
    copied=true
fi

typecheck_config=$(mktemp "$project_dir/.proxy-typecheck.XXXXXXXX.json")
printf '%s\n' '{"extends":"./tsconfig.json","files":["./proxy.ts"],"include":[]}' > "$typecheck_config"
echo "Type-checking proxy.ts and its imports..."
"$bun_path" run "$project_dir/node_modules/typescript/bin/tsc" --project "$typecheck_config"

# Escape systemd quoting/specifiers and sed replacement characters.
escape_unit_value() {
    case $1 in
        *'
'*) echo "Paths and usernames must not contain newlines." >&2; return 1 ;;
    esac
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' |
        sed -e 's/[\\&|]/\\&/g'
}

escaped_user=$(escape_unit_value "$service_user")
escaped_dir=$(printf '%s' "$project_dir/." | sed -e 's/%/%%/g' -e 's/[\\&|]/\\&/g')
escaped_bun=$(escape_unit_value "$(printf '%s' "$bun_path" | sed 's/\$/$$/g')")
escaped_proxy=$(escape_unit_value "$(printf '%s' "$proxy" | sed 's/\$/$$/g')")
unit_file=$(mktemp)
sed -e "s|@USER@|$escaped_user|g" \
    -e "s|@DIRECTORY@|$escaped_dir|g" \
    -e "s|@BUN@|$escaped_bun|g" \
    -e "s|@PROXY@|$escaped_proxy|g" \
    "$script_dir/jellyStreamBridge.service" > "$unit_file"

if [ "$(id -u)" -eq 0 ]; then
    install -m 644 "$unit_file" /etc/systemd/system/jellyStreamBridge.service
    systemctl daemon-reload
    systemctl enable jellyStreamBridge.service
else
    sudo -A install -m 644 "$unit_file" /etc/systemd/system/jellyStreamBridge.service
    sudo -A systemctl daemon-reload
    sudo -A systemctl enable jellyStreamBridge.service
fi

echo "Service installed and enabled. Start it with: sudo systemctl start jellyStreamBridge.service"