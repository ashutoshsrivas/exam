#!/usr/bin/env bash
# One-time (idempotent) production hardening for exam-slot.geu.ac.in.
# Run on the server as ubuntu:  bash ~/exam-next/deploy/harden.sh
# Targets the failure modes of a small EC2 box: memory exhaustion (Apache
# prefork + mod_php, untuned MySQL), a hung-but-alive Node process, and logs
# filling the disk.
set -euo pipefail
APP=/home/ubuntu/exam-next
MEM_MB=$(free -m | awk '/^Mem:/{print $2}')
echo "RAM: ${MEM_MB} MB"

# --- 1. Swap: a cushion so a spike degrades instead of OOM-killing MySQL --------
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap -q /swapfile && sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-exam.conf >/dev/null && sudo sysctl -q -p /etc/sysctl.d/99-exam.conf

# --- 2. MySQL sized for the box (dataset is a few MB) ----------------------------
POOL=$(( MEM_MB >= 3500 ? 512 : (MEM_MB >= 1800 ? 256 : 128) ))
sudo tee /etc/mysql/mysql.conf.d/zz-exam.cnf >/dev/null <<EOF
[mysqld]
performance_schema      = OFF
innodb_buffer_pool_size = ${POOL}M
innodb_log_buffer_size  = 8M
max_connections         = 80
table_open_cache        = 400
thread_cache_size       = 16
tmp_table_size          = 16M
max_heap_table_size     = 16M
EOF
sudo systemctl restart mysql
echo "MySQL: buffer pool ${POOL}M, performance_schema off"

# --- 3. Apache: event MPM + PHP-FPM instead of prefork + mod_php -----------------
# prefork forks a ~30 MB process per connection; a booking rush of a few hundred
# users is enough to exhaust RAM. event serves the proxy with cheap threads.
# phpMyAdmin keeps working through php-fpm.
if apache2ctl -M 2>/dev/null | grep -q mpm_prefork; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq php8.3-fpm >/dev/null
  sudo a2dismod -q php8.3 mpm_prefork || true
  sudo a2enmod -q mpm_event proxy_fcgi setenvif
  sudo a2enconf -q php8.3-fpm
fi
sudo sed -i -E 's/^pm = .*/pm = ondemand/; s/^pm.max_children = .*/pm.max_children = 4/' /etc/php/8.3/fpm/pool.d/www.conf 2>/dev/null || true
sudo systemctl restart php8.3-fpm 2>/dev/null || true
sudo a2enmod -q proxy proxy_http headers rewrite

# Friendly page Apache serves itself if Node is momentarily unreachable, instead
# of a bare 502/503. It retries on its own, so a restart is invisible beyond a blink.
sudo mkdir -p /var/www/exam-maint
sudo tee /var/www/exam-maint/busy.html >/dev/null <<'EOF'
<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5"><title>One moment…</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f5f7fa;color:#1e293b}
div{text-align:center;padding:24px}p{color:#64748b}</style></head>
<body><div><h1>One moment…</h1><p>The portal is busy. This page will retry automatically in a few seconds.</p></div></body></html>
EOF

sudo tee /etc/apache2/sites-available/exam-slot-le-ssl.conf >/dev/null <<'EOF'
<IfModule mod_ssl.c>
<VirtualHost *:443>
    ServerName exam-slot.geu.ac.in
    ServerAdmin webmaster@localhost
    ErrorLog ${APACHE_LOG_DIR}/exam_error.log
    CustomLog ${APACHE_LOG_DIR}/exam_access.log combined

    ProxyPreserveHost On
    ProxyRequests Off
    ProxyTimeout 60
    RequestHeader set X-Forwarded-Proto "https"

    # Old PHP bookmarks (RewriteRule, not RedirectMatch: mod_alias loses to ProxyPass)
    RewriteEngine On
    RewriteRule ^/login\.php$ /login [R=301,L]
    RewriteRule ^/(index|logout)\.php$ / [R=301,L]
    RewriteRule ^/(admin|user)/.*\.php$ / [R=301,L]

    Alias /__busy /var/www/exam-maint
    <Directory /var/www/exam-maint>
        Require all granted
    </Directory>
    ErrorDocument 502 /__busy/busy.html
    ErrorDocument 503 /__busy/busy.html

    # retry=0: never blacklist a backend after one failed connect (the default
    # is 60 s of guaranteed errors after a 2-second restart).
    ProxyPass        /__busy !
    ProxyPass        /phpmyadmin !
    ProxyPass        /api/ http://127.0.0.1:4000/api/ retry=0 connectiontimeout=5 timeout=60 keepalive=On
    ProxyPassReverse /api/ http://127.0.0.1:4000/api/
    ProxyPass        /     http://127.0.0.1:3000/     retry=0 connectiontimeout=5 timeout=60 keepalive=On
    ProxyPassReverse /     http://127.0.0.1:3000/

    # Next's hashed build assets never change; let browsers keep them.
    <LocationMatch "^/_next/static/">
        Header set Cache-Control "public, max-age=31536000, immutable"
    </LocationMatch>

SSLCertificateFile /etc/letsencrypt/live/exam-slot.geu.ac.in/fullchain.pem
SSLCertificateKeyFile /etc/letsencrypt/live/exam-slot.geu.ac.in/privkey.pem
Include /etc/letsencrypt/options-ssl-apache.conf
</VirtualHost>
</IfModule>
EOF
sudo apache2ctl configtest
sudo systemctl restart apache2
echo "Apache: $(apache2ctl -M 2>/dev/null | grep -o 'mpm_[a-z]*')"

# --- 4. Node processes under the ecosystem file ---------------------------------
cd $APP/backend && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm install --omit=dev --no-audit --no-fund >/dev/null
node -e "import('bcrypt').then(()=>console.log('native bcrypt: ok')).catch(()=>console.log('native bcrypt: unavailable, using bcryptjs'))"
cd $APP
pm2 delete exam-backend exam-frontend >/dev/null 2>&1 || true
pm2 start ecosystem.config.cjs
pm2 install pm2-logrotate >/dev/null 2>&1 || true
pm2 set pm2-logrotate:max_size 20M >/dev/null
pm2 set pm2-logrotate:retain 5 >/dev/null
sudo env PATH="$PATH:/usr/bin" pm2 startup systemd -u ubuntu --hp /home/ubuntu >/dev/null
pm2 save >/dev/null

# --- 5. Watchdog: pm2 restarts crashed processes, not hung ones -------------------
sudo tee /usr/local/bin/exam-watchdog >/dev/null <<'EOF'
#!/bin/sh
# Reload a Node app that is running but no longer answering.
export PM2_HOME=/home/ubuntu/.pm2
curl -fs -m 10 http://127.0.0.1:4000/health >/dev/null || { sleep 5; curl -fs -m 10 http://127.0.0.1:4000/health >/dev/null || { logger exam-watchdog: backend unresponsive, reloading; pm2 reload exam-backend; }; }
curl -fs -m 15 -o /dev/null http://127.0.0.1:3000/login || { sleep 5; curl -fs -m 15 -o /dev/null http://127.0.0.1:3000/login || { logger exam-watchdog: frontend unresponsive, restarting; pm2 restart exam-frontend; }; }
EOF
sudo chmod 755 /usr/local/bin/exam-watchdog
echo '* * * * * ubuntu /usr/local/bin/exam-watchdog' | sudo tee /etc/cron.d/exam-watchdog >/dev/null

# --- 6. Report ---------------------------------------------------------------------
sleep 5
pm2 ls
free -m | head -2; df -h / | tail -1
curl -s -o /dev/null -w "https /login -> %{http_code}\n" https://exam-slot.geu.ac.in/login || true
curl -s -m 5 http://127.0.0.1:4000/health && echo "  <- backend"
