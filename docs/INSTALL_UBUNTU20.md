# Установка на Ubuntu 20 (42d + Explorer-Light)

Explorer-Light работает напрямую с 42-coin Core по JSON-RPC. **База данных (MongoDB) не нужна** — все данные берутся напрямую из Core.

## 2. Install dependencies

```bash
echo "nameserver 8.8.8.8" | sudo tee /etc/resolv.conf > /dev/null   # при проблемах с DNS

sudo -- sh -c 'apt-get update; apt-get upgrade -y; apt-get dist-upgrade -y; apt-get autoremove -y; apt-get autoclean -y'

sudo apt-get install unzip p7zip-full software-properties-common git nano screen nginx -y

curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
sudo apt-get install -y nodejs
node --version   # должен быть v20.x
```

## 3. Setup 42d

```bash
wget "https://github.com/42-coin/42/releases/download/v0.13.0/42_v0.13.0-x86_64-ubuntu20.zip"
unzip 42_v0.13.0-x86_64-ubuntu20.zip
chmod +x 42d

wget "https://github.com/42-coin/42/releases/download/v0.13.0/42-leveldb_blockchain_557122_linux.7z"
mkdir .42 && 7z x 42-leveldb_blockchain_557122_linux.7z -o.42

./42d -daemon
./42d getblockcount
```

`nano .42/42.conf` — обязательные строки:

```ini
rpcuser=user
rpcpassword=ВАШ_ПАРОЛЬ
rpcport=2121
daemon=1
server=1
rpcallowip=127.0.0.1
txindex=1
```

Сохранить: `Ctrl+X, Y, Enter`. Перезапустить: `./42d stop && ./42d -daemon`.

## 4. Install explorer

```bash
git clone -b vibe/port-rpc-first-test-build-e5a63f https://github.com/n1ktit0v/Explorer-Light
cd Explorer-Light && npm install --production
cp .env.example .env
```

## 5. Configure .env (без базы данных)

```bash
nano .env
```

```ini
HOST=127.0.0.1
PORT=3001
RPC_HOST=127.0.0.1
RPC_PORT=2121
RPC_USER=user
RPC_PASSWORD=ВАШ_ПАРОЛЬ_ИЗ_42_CONF
```

Остальное можно оставить по умолчанию. Сохранить: `Ctrl+X, Y, Enter`.

## 6. Add cron (автозапуск)

```bash
crontab -e
```

В конец файла (путь к 42d подставьте свой):

```cron
@reboot /root/42d -daemon
@reboot cd /root/Explorer-Light && /usr/bin/npm start >> /var/log/42-coin-explorer-light.log 2>&1
```

Сохранить: `Ctrl+X, Y, Enter`. Проверка: `crontab -l`.

## 7. Start explorer

```bash
cd /root/Explorer-Light
npm start
```

Или в tmux: `tmux new -s explorer`, затем `npm start`, отцепиться `Ctrl+B, D`.

Открыть: `http://<IP_СЕРВЕРА>:3001/`

## 8. Troubleshooting

- Эксплорер на нулевой высоте / не видит блоки:
  ```bash
  cd /root/Explorer-Light
  node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(console.log)"
  # ok:true и большой height — значит RPC подключён
  ```
- Проверьте, что 42d запущен: `./42d getblockcount` (или `42-cli getblockcount`).
- Логи эксплорера: `/var/log/42-coin-explorer-light.log` (если запуск через cron) или вывод `npm start`.
- Проверьте права на каталог состояния: `/var/lib/42-coin-explorer-light` (создаётся автоматически, mode 0750).
