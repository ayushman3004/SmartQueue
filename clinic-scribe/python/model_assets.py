from pathlib import Path

MODELS = Path(__file__).resolve().parents[1] / "models"
GGUF = "qwen2.5-1.5b-instruct-q4_k_m.gguf"
VOSK_PACKS = {
    "en-US": "vosk-model-small-en-us-0.15",
    "en-IN": "vosk-model-small-en-in-0.4",
    "hi-IN": "vosk-model-small-hi-0.22",
}
