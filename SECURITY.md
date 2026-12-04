# Security

This app is a local tool. It listens on `127.0.0.1` only.

Spotify refresh tokens and Apple Music user tokens are written under `data/` with mode `0600`. Do not commit that folder, `.env`, `config.local.json`, or an Apple `.p8` key. The server does not log tokens or request bodies.

If you believe you found a vulnerability, open a private security advisory on GitHub instead of a public issue. Do not include tokens, keys, or exported libraries in the report.
