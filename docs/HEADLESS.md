# Downbound headless operation (local control)

The headless runtime uses the existing download manager and database, without opening a desktop window. It is opt-in, with a separate profile. It does not automatically start a Windows service, add a firewall exception, or listen on the LAN.

## Configuration

Create a new dedicated profile path whose parent already exists, and choose an existing download directory. Prepare a TLS key and certificate trusted by your local API client (with localhost / 127.0.0.1 SAN), and a random 32-byte base64url access token in a private file. Protect the token and key with your OS account permissions. Never put tokens in command lines, URLs, screenshots or shared files.

Create a JSON config with absolute paths:
- profile
- downloadPath
- keyFile
- certFile
- tokenFile
- port (optional; 0 chooses an available loopback port)

On Windows, from the installed application's directory, run in PowerShell:

    $env:ELECTRON_RUN_AS_NODE = '1'
    & .\Downbound.exe .\resources\headless-launcher.js 'C:\path\to\headless.json'
    Remove-Item Env:ELECTRON_RUN_AS_NODE

The service prints its local address and port, but not the access token. Stop it with Ctrl+C or type stop in an interactive terminal. Do not share this profile with the desktop app. If interrupted forcibly, verify the process really exited before manually removing the dedicated profile lock.

## HTTPS API

Send Authorization: Bearer <token> and validate the TLS certificate. No browser-origin requests or URL tokens are accepted.

- GET /v1/downloads: list non-private jobs; no original URLs, paths or headers.
- POST /v1/downloads: JSON body {"url":"https://example.org/file.zip"}; submits an ordinary HTTP(S) download using the profile's default destination.
- POST /v1/downloads/<id>/pause
- POST /v1/downloads/<id>/resume

The endpoint is localhost-only. A phone-access pairing and network exposure feature has not been released. There is no remote shell, file browsing or arbitrary command API.

## Custom DNS

In Settings > Downloads, select a preset or enter one to four literal resolver IP addresses, optionally with ports. Changes affect new ordinary HTTP(S) transfers (including their checksum sidecar). They do not change OS DNS, and do not apply to torrents, browser-owned transfers, external media tools, or specialized public-provider policies. A failing configured resolver does not fall back to system DNS. This setting is not a VPN kill switch.
