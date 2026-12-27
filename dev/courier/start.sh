set -e
sed -i 's/^authmodulelist=.*/authmodulelist="authuserdb"/' /etc/courier/authdaemonrc
sed -i 's/^MAXPERIP=.*/MAXPERIP=40/; s/^IMAP_EMPTYTRASH=.*/IMAP_EMPTYTRASH=/' /etc/courier/imapd
touch /etc/courier/userdb && chmod 600 /etc/courier/userdb
for user in me@example.jp info@example.jp shop@example.com; do
  home=/home/vmail/$user
  [ -d "$home/Maildir" ] || { mkdir -p "$home"; maildirmake "$home/Maildir"; chown -R vmail:vmail /home/vmail; }
  userdb "$user" set uid=5000 gid=5000 home="$home" mail="$home/Maildir"
  userdb "$user" set systempw="$(echo password | userdbpw -md5)"
done
makeuserdb
mkdir -p /run/courier/authdaemon
authdaemond start
/usr/sbin/imapd start
exec sleep infinity
