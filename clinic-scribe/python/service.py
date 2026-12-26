"""Private Render service. Only the authenticated ServeQ API may submit data."""
import asyncio
import json
import os
import re
import secrets
from threading import BoundedSemaphore, Lock

from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError

from model_assets import GGUF, MODELS, VOSK_PACKS
from models import FIELDS, RATE, ROLES, VoskEngine, text_engine

MAX_TEXT = 64000
MAX_FRAME = RATE * 2 // 5


def create_app(token, speech, classify):
    if not re.fullmatch(r"[0-9a-fA-F]{64}", token or "") or not speech:
        raise ValueError("Configure the service secret and speech models.")
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None,
                  telemetry={"auto_configure": False, "tracing": False, "metrics": False, "logs": False})
    streams = BoundedSemaphore(4)
    model_lock = Lock()

    def authorized(request):
        credential = request.headers.get("authorization", "").encode()
        return ("origin" not in request.headers and not request.url.query and
                secrets.compare_digest(credential, f"Bearer {token}".encode()))

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        if not authorized(request):
            return Response(status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid(_request, _error):
        return Response(status_code=400)

    @app.get("/ready")
    async def ready():
        return {"languages": list(speech)}

    @app.websocket("/live/{locale}")
    async def live(socket: WebSocket, locale: str):
        if not authorized(socket) or locale not in speech or not streams.acquire(blocking=False):
            await socket.close(code=1008)
            return
        try:
            await socket.accept()
            recognizer = await asyncio.to_thread(speech[locale].recognizer)
            await socket.send_json({"ready": True})
            total = start = 0
            while True:
                frame = await asyncio.wait_for(socket.receive(), 12)
                if frame["type"] == "websocket.disconnect":
                    return
                if frame.get("text") == "finish":
                    final = json.loads(await asyncio.to_thread(recognizer.FinalResult))
                    await socket.send_json({"text": final["text"], "start": start, "done": True})
                    await socket.close()
                    return
                pcm = frame.get("bytes")
                if not pcm or len(pcm) % 2 or len(pcm) > MAX_FRAME or total + len(pcm) > RATE * 2 * 301:
                    await socket.close(code=1008)
                    return
                total += len(pcm)
                if await asyncio.to_thread(recognizer.AcceptWaveform, pcm):
                    text = json.loads(recognizer.Result())["text"]
                    await socket.send_json({"text": text, "start": start})
                    start = total / (RATE * 2)
                else:
                    await socket.send_json({"partial": json.loads(recognizer.PartialResult())["partial"]})
        except WebSocketDisconnect:
            return
        except Exception:
            # Never propagate library errors containing speech.
            await socket.close(code=1011)
        finally:
            streams.release()

    def infer(batch, speakers):
        if not model_lock.acquire(blocking=False):
            raise HTTPException(503)
        try:
            return classify(batch, speakers=True) if speakers else classify(batch)
        except Exception:
            raise HTTPException(503) from None
        finally:
            model_lock.release()

    async def statements(request):
        if request.headers.get("content-type") != "application/json":
            raise HTTPException(415)
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_TEXT:
                raise HTTPException(413)
            body.extend(chunk)
        try:
            turns = json.loads(body)
        except (ValueError, RecursionError):
            raise HTTPException(400) from None
        if not isinstance(turns, list) or not 1 <= len(turns) <= 250:
            raise HTTPException(400)
        return turns

    async def predict(request, turns, *, speakers=False):
        selections = []
        allowed = ROLES if speakers else FIELDS
        for i in range(0, len(turns), 8):
            if await request.is_disconnected():
                return Response(status_code=499)
            batch = turns[i:i + 8]
            labels = await asyncio.to_thread(infer, batch, speakers)
            if (not isinstance(labels, list) or len(labels) != len(batch)
                    or any(label not in allowed for label in labels)):
                raise HTTPException(502)
            selections.extend(labels)
        if speakers:
            return {"roles": selections}
        return {"selections": [label if turn["role"] == "doctor" or label == "symptoms" else "omit"
                               for label, turn in zip(selections, turns)]}

    def valid_text(text):
        return isinstance(text, str) and text.strip() and len(text) <= 10000

    @app.post("/roles")
    async def identify_speakers(request: Request):
        segments = await statements(request)
        if not all(valid_text(text) for text in segments):
            raise HTTPException(400)
        return await predict(request, segments, speakers=True)

    @app.post("/classify")
    async def extract(request: Request):
        turns = await statements(request)
        for turn in turns:
            if (not isinstance(turn, dict) or set(turn) != {"role", "text"}
                    or turn["role"] not in ("doctor", "patient") or not valid_text(turn["text"])):
                raise HTTPException(400)
        return await predict(request, turns)

    return app


if __name__ == "__main__":
    import uvicorn

    key = os.environ["SCRIBE_SERVICE_TOKEN"]
    engines = {locale: VoskEngine(MODELS / name) for locale, name in VOSK_PACKS.items()}
    application = create_app(key, engines, text_engine(MODELS / GGUF))
    uvicorn.run(application, host="0.0.0.0", port=int(os.getenv("PORT", "10000")), proxy_headers=False,
                access_log=False, lifespan="off", ws_max_size=MAX_FRAME, ws_max_queue=16, ws_per_message_deflate=False)
