#!@PREFIX@/bin/sh
# Installed to ~/.termux/boot/ by termux/install.sh. Termux:Boot runs it when
# the phone starts. Keeps the CPU awake and starts the bot once Wi-Fi is up.
termux-wake-lock
sleep 30
exec @PREFIX@/bin/bash @DIR@/termux/kb start
