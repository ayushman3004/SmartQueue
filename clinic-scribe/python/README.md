# Render inference service

The [private Docker image](../Dockerfile) installs Vosk packs for US English, Indian English and Hindi, plus Qwen2.5 1.5B Instruct Q4_K_M. The build checks SHA-256 digests before installing weights. The API is the sole caller. See [deployment instructions](../PRODUCTION.md).

- Authenticated `GET /ready` returns loaded locales. The service rejects browser origins and missing or invalid credentials.
- `/live/{locale}` accepts one private WebSocket per uninterrupted stretch of speech. Each recognizer has separate state. Send mono signed 16-bit PCM at 16 kHz in frames of up to 6,400 bytes. Send the text message `finish` to drain the final result. The service limits concurrent streams and rejects idle, malformed or oversized input.
- `POST /roles` accepts an ordered array of up to 250 masked transcript strings (64 KB total) and returns one `doctor`, `patient` or `unknown` label per segment. Qwen infers roles from text before clinician review. The model uses a fixed prompt and cannot change the transcript.
- `POST /classify` accepts up to 250 reviewed statements and 64 KB. It returns one constrained field label per statement. A busy or unavailable model yields a rules-only draft in the browser. No external model fallback is configured.

Run contract tests without opening a network listener or downloading models. From the repository root, create a Python 3.12 virtual environment at `clinic-scribe/.venv`, install FastAPI from the pinned requirements plus the test client dependency, then run the tests.

```sh
python3.12 -m venv clinic-scribe/.venv
clinic-scribe/.venv/bin/pip install "$(grep '^fastapi==' clinic-scribe/python/requirements.txt)" httpx
npm run test:scribe-python
```
