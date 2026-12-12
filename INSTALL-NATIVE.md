# SSH Web Terminal без Docker (Linux + systemd)

Установщик разворачивает проверенный публичный релиз **v0.2.0**. Он добавляет отдельную службу `ssh-web-terminal-native`, приватный каталог с Node.js 24 LTS и отдельного системного пользователя. Не меняет системную версию Node.js, SSH, файрвол, Caddy или Nginx. Поддерживаются Linux x86-64 и ARM64 с glibc и запущенным systemd.

## 1. Проверить зависимости и запустить

На Debian или Ubuntu, если не хватает базовых команд:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssl openssh-client iproute2 xz-utils
```

Скачай `install-native.sh` из этой ветки репозитория и просмотри его перед запуском. На **самом VPS** выполни:

```bash
sudo bash install-native.sh https://ssh.example.com root
```

Замени `ssh.example.com` своим поддоменом, а `root` — своим SSH-логином, если он другой. Ставить системный Node.js не нужно. Если SSH на другом порту, укажи его третьим параметром. Если ключ сервера не Ed25519 или файл лежит в другом месте, укажи доверенный файл **публичного** ключа четвёртым параметром:

```bash
sudo bash install-native.sh https://ssh.example.com admin 2222 /etc/ssh/ssh_host_rsa_key.pub
```

Установщик сверяет публичный SHA256 Node.js и закреплённый коммит приложения. Он настроит первый SSH-профиль на `127.0.0.1` этого VPS; SSH должен слушать на этом адресе либо на всех интерфейсах. Пароли SSH и приватные ключи установщик не запрашивает и не сохраняет.

## 2. Подключить HTTPS

Панель сама слушает только `127.0.0.1:8787`. Домен должен вести на VPS и совпадать с параметром установки. На существующем Caddy добавь **отдельный** блок, не заменяя чужие сайты:

```caddyfile
ssh.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Проверь и перезагрузи Caddy по инструкции для твоей установки. Для Nginx потребуется проксирование WebSocket. Не открывай `8787` наружу. Код доступа к панели покажет команда, запущенная тобой на VPS:

```bash
sudo grep '^PANEL_TOKEN=' /etc/ssh-web-terminal-native/panel.env
```

Не передавай этот код и SSH-пароли в чат. После входа в панель можно настроить другие разрешённые SSH-цели в `/etc/ssh-web-terminal-native/hosts.json` и перезапустить службу.

## 3. Проверка и управление

```bash
sudo systemctl status ssh-web-terminal-native --no-pager
curl -I http://127.0.0.1:8787/
sudo journalctl -u ssh-web-terminal-native -n 50 --no-pager
sudo systemctl restart ssh-web-terminal-native
```

Профили хранятся в `/var/lib/ssh-web-terminal-native/profiles.json`, настройки — в `/etc/ssh-web-terminal-native`. Для обновления сначала сохрани их. Установщик первой установки намеренно не перезаписывает существующую службу и данные; повторный запуск — не обновление.

## 4. Остановка и удаление

Остановить и убрать из автозапуска, **сохранив код, настройки и профили**:

```bash
sudo systemctl disable --now ssh-web-terminal-native
```

Удалить службу из systemd, сохранив настройки и профили:

```bash
sudo rm /etc/systemd/system/ssh-web-terminal-native.service
sudo systemctl daemon-reload
```

При полном удалении после резервного копирования удаляй только свои каталоги `/opt/ssh-web-terminal-native`, `/etc/ssh-web-terminal-native` и `/var/lib/ssh-web-terminal-native`. Удаление последнего стирает профили. После остановки убери только блок этого домена из своего обратного прокси.

Справка: [Node.js](https://nodejs.org/en/download) · [systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).
