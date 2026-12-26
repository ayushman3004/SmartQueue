"""Explicit, one-time model setup. Never called by the recording service."""
import hashlib
import subprocess
import tempfile
import zipfile
from pathlib import Path

from model_assets import GGUF, MODELS, VOSK_PACKS

VOSK_HASHES = {
    "en-US": "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498",
    "en-IN": "20663dcac4d5cb783a579c54d98339344a688e4ec6e1b4a4b059fd1235454cc7",
    "hi-IN": "7c50a10866889f0ac21d912c20537a055a597ed09fc1d3e5bcd798f9f0017e48",
}
GGUF_HASH = "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e"


def download(url, target, expected):
    if not target.exists():
        partial = target.with_suffix(target.suffix + ".part")
        subprocess.run(["curl", "--proto", "=https", "-fsSL", "--connect-timeout", "15", "--retry", "3", "-C", "-",
                        "-o", str(partial), url], check=True)
    else:
        partial = target
    with partial.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise SystemExit(f"Checksum mismatch. Inspect {partial} before retrying.")
    if partial != target:
        partial.rename(target)


def main():
    MODELS.mkdir(exist_ok=True)
    for locale, name in VOSK_PACKS.items():
        target = MODELS / name
        if target.exists():
            print(f"Keeping installed pack {name}")
            continue
        archive = MODELS / f"{name}.zip"
        download(f"https://alphacephei.com/vosk/models/{name}.zip", archive, VOSK_HASHES[locale])
        with tempfile.TemporaryDirectory(dir=MODELS) as staging, zipfile.ZipFile(archive) as zip_file:
            zip_file.extractall(staging)
            (Path(staging) / name).rename(target)
    download(f"https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/{GGUF}",
             MODELS / GGUF, GGUF_HASH)
    print("Verified speech and classification models.")


if __name__ == "__main__":
    main()
