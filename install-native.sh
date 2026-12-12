#!/usr/bin/env bash
# Native installation of the published v0.2.0 release on the current Linux VPS.
set -euo pipefail
umask 077

APP=ssh-web-terminal-native
ACCOUNT=sshwebterm
INSTALL_DIR=/opt/ssh-web-terminal-native
CONFIG_DIR=/etc/ssh-web-terminal-native
STATE_DIR=/var/lib/ssh-web-terminal-native
UNIT=/etc/systemd/system/ssh-web-terminal-native.service
VERSION=v0.2.0
RELEASE_COMMIT=87f6c9debee6de10fb92731db04dc5f485c8308a
REPO=https://github.com/samur005/ssh-web-terminal.git

die(){ printf 'Ошибка: %s\n' "$*" >&2; exit 1; }
usage(){
  cat <<'HELP'
sudo bash install-native.sh https://ssh.example.com [ssh-user] [ssh-port] [host-public-key]
Например: sudo bash install-native.sh https://terminal.example.com root
По умолчанию: SSH-пользователь root, порт 22 и /etc/ssh/ssh_host_ed25519_key.pub.
Первый SSH-профиль указывает на этот VPS (127.0.0.1). SSH-пароль скрипт не запрашивает.
HELP
}
if [[ ${1:-} == --help || ${1:-} == -h ]]; then usage; exit 0; fi
if (( $# < 1 || $# > 4 )); then usage >&2; exit 2; fi
ORIGIN=$1
SSH_USER=${2:-root}
SSH_PORT=${3:-22}
HOST_KEY=${4:-/etc/ssh/ssh_host_ed25519_key.pub}
[[ $ORIGIN =~ ^https://([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z][A-Za-z0-9-]*$ ]] || die 'Укажи HTTPS-домен без пути и без завершающего слеша.'
[[ $SSH_USER =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}$ ]] || die 'Недопустимый SSH-логин.'
[[ $SSH_PORT =~ ^[1-9][0-9]{0,4}$ ]] && (( 10#$SSH_PORT <= 65535 )) || die 'Недопустимый SSH-порт.'
[[ ${EUID:-1000} -eq 0 ]] || die 'Нужен запуск через sudo.'
[[ $(uname -s) == Linux ]] || die 'Поддерживается только Linux.'
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) die 'Нужен Linux x86_64 или ARM64.' ;;
esac
for cmd in awk curl git install openssl runuser sha256sum ssh-keygen ss systemctl tar useradd xz; do
  command -v "$cmd" >/dev/null || die "Не найдена команда $cmd. Сначала установи системные зависимости из INSTALL-NATIVE.md."
done
[[ -d /run/systemd/system ]] || die 'Этот сервер не запущен с systemd.'
for p in "$INSTALL_DIR" "$CONFIG_DIR" "$STATE_DIR" "$UNIT"; do
  [[ ! -e $p && ! -L $p ]] || die "Уже существует $p. Установщик не перезаписывает установки."
done
if getent passwd "$ACCOUNT" >/dev/null || getent group "$ACCOUNT" >/dev/null; then die "Системный пользователь или группа $ACCOUNT уже существует."; fi
if ! listeners=$(ss -H -ltn 'sport = :8787'); then die 'Не удалось проверить локальный порт 8787.'; fi
[[ -z $listeners ]] || die 'Порт 8787 уже занят. Чужие службы не тронуты.'
[[ -r $HOST_KEY ]] || die 'SSH-публичный ключ не найден; укажи доверенный файл .pub четвёртым аргументом.'
fingerprint=$(ssh-keygen -l -E sha256 -f "$HOST_KEY" | awk 'NR==1 {print $2}')
[[ $fingerprint =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || die 'Не удалось прочитать SHA256-отпечаток.'

stage=$(mktemp -d /opt/ssh-web-terminal-native.install.XXXXXX)
cleanup(){ rm -rf -- "$stage"; }
trap cleanup EXIT
chmod 0755 "$stage"
install -d -m 0755 "$stage/runtime"
dl(){ curl -fsSL --proto '=https' --tlsv1.2 --retry 2 --connect-timeout 10 --max-time 180 "$@"; }

printf 'Загружаю Node.js 24 LTS и SSH Web Terminal %s…\n' "$VERSION"
dl https://nodejs.org/dist/index.tab -o "$stage/node-index.tab"
node_release=$(awk -F '\t' '$1 ~ /^v24\.[0-9]+\.[0-9]+$/ && $10 != "-" && $10 != "" {print $1; exit}' "$stage/node-index.tab")
[[ $node_release =~ ^v24\.[0-9]+\.[0-9]+$ ]] || die 'Не удалось определить версию Node.js 24 LTS.'
archive="node-$node_release-linux-$arch.tar.xz"
dl "https://nodejs.org/dist/$node_release/SHASUMS256.txt" -o "$stage/node-sums.txt"
dl "https://nodejs.org/dist/$node_release/$archive" -o "$stage/$archive"
awk -v name="$archive" '$2==name {print $1 "  " $2; found=1} END{if(!found)exit 1}' "$stage/node-sums.txt" > "$stage/node-check.sha256"
(cd "$stage" && sha256sum -c node-check.sha256)
tar -xJf "$stage/$archive" -C "$stage/runtime" --strip-components=1 --no-same-owner
chmod -R a+rX "$stage/runtime"
"$stage/runtime/bin/node" --version

useradd --system --user-group --no-create-home --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$ACCOUNT"
install -d -m 0750 -o "$ACCOUNT" -g "$ACCOUNT" "$STATE_DIR"
install -d -m 0755 -o "$ACCOUNT" -g "$ACCOUNT" "$stage/app"
runuser -u "$ACCOUNT" -- env HOME="$STATE_DIR" git clone --quiet --depth 1 --branch "$VERSION" "$REPO" "$stage/app"
actual=$(runuser -u "$ACCOUNT" -- git -C "$stage/app" rev-parse HEAD)
[[ $actual == "$RELEASE_COMMIT" ]] || die 'Тег GitHub не совпал с проверенным коммитом релиза.'
count=$(grep -Fxc "server.listen(8080,'0.0.0.0');" "$stage/app/server.js" || true)
[[ $count == 1 ]] || die 'Не удалось безопасно заменить адрес прослушивания панели.'
sed -i "s/^server\.listen(8080,'0\.0\.0\.0');$/server.listen(8787,'127.0.0.1');/" "$stage/app/server.js"
grep -Fxq "server.listen(8787,'127.0.0.1');" "$stage/app/server.js" || die 'Слушатель loopback не настроен.'
(
  cd "$stage/app"
  runuser -u "$ACCOUNT" -- env HOME="$STATE_DIR" PATH="$stage/runtime/bin:/usr/bin:/bin" "$stage/runtime/bin/npm" ci --omit=dev --ignore-scripts --no-audit --no-fund --cache "$STATE_DIR/npm-cache"
)
rm -rf -- "$stage/app/.git"
chmod -R a+rX "$stage/app"
chown -R root:root "$stage/app"
install -d -m 0755 "$INSTALL_DIR"
mv -- "$stage/app" "$stage/runtime" "$INSTALL_DIR/"
install -d -m 0750 -o root -g "$ACCOUNT" "$CONFIG_DIR"

token=$(openssl rand -hex 32)
[[ $token =~ ^[0-9a-f]{64}$ ]] || die 'Не удалось создать код доступа.'
cat > "$stage/panel.env" <<CONF
PANEL_ORIGIN=$ORIGIN
PANEL_TOKEN=$token
HOSTS_FILE=$CONFIG_DIR/hosts.json
PROFILES_FILE=$STATE_DIR/profiles.json
CONF
unset token
install -m 0600 -o root -g root "$stage/panel.env" "$CONFIG_DIR/panel.env"
printf '[{"id":"local-vps","name":"Этот VPS","host":"127.0.0.1","port":%s,"user":"%s","fingerprint":"%s"}]\n' "$SSH_PORT" "$SSH_USER" "$fingerprint" > "$stage/hosts.json"
install -m 0640 -o root -g "$ACCOUNT" "$stage/hosts.json" "$CONFIG_DIR/hosts.json"
cat > "$stage/$APP.service" <<SERVICE
[Unit]
Description=SSH Web Terminal (native Node.js)
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$ACCOUNT
Group=$ACCOUNT
WorkingDirectory=$INSTALL_DIR/app
EnvironmentFile=$CONFIG_DIR/panel.env
ExecStart=$INSTALL_DIR/runtime/bin/node $INSTALL_DIR/app/server.js
Restart=on-failure
RestartSec=3
StateDirectory=$APP
StateDirectoryMode=0750
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
SERVICE
install -m 0644 "$stage/$APP.service" "$UNIT"
systemctl daemon-reload
systemctl enable --now "$APP.service"

healthy=0
for (( i=0; i<10; i++ )); do
  if curl -fsS --noproxy '*' --max-time 2 http://127.0.0.1:8787/ -o "$stage/health.html" && grep -Fq 'SSH Web Terminal' "$stage/health.html"; then healthy=1; break; fi
  sleep 1
done
if [[ $healthy -ne 1 ]]; then
  systemctl stop "$APP.service" || true
  die "Проверка панели не прошла; собственная служба остановлена. Посмотри: journalctl -u $APP -n 50 --no-pager"
fi
printf '\nПанель запущена на 127.0.0.1:8787. Настрой HTTPS-прокси для %s.\n' "$ORIGIN"
printf 'Код доступа можно посмотреть на VPS: sudo grep "^PANEL_TOKEN=" %s/panel.env\n' "$CONFIG_DIR"
