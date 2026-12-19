# Paisay Dou WhatsApp relay update for Windows

Use this ZIP on the Windows laptop that already runs the Paisay Dou relay. Extract all files, open PowerShell in the extracted folder, and run:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Update-Relay.ps1

The update replaces the plugin files in the existing OpenClawGateway WSL installation and briefly restarts OpenClaw. It uses the existing backend URL, private key, allowed numbers, pilot sender setting, WhatsApp session, and local queue. There are no credentials in the ZIP.

Check the connection in the same PowerShell window:

    wsl.exe -d OpenClawGateway -u openclaw -- openclaw channels status --probe

The relay checks the backend reminder queue shortly after startup and every five minutes afterward. It claims at most one reminder per check. Review outcomes in Paisay Dou under Admin dashboard → Previous batches → Refresh results. Gateway acceptance records the send acknowledgment. The WhatsApp conversation shows delivery ticks. If a send is marked uncertain, check the chat before creating another reminder.
