# Courier IMAP with test accounts. Every password is "password". Development only.
FROM ubuntu:22.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends courier-imap courier-authdaemon
RUN useradd -u 5000 -m vmail
COPY start.sh /start.sh
CMD ["sh", "/start.sh"]
