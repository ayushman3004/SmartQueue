FROM python:3.12-slim-bookworm AS tools
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake curl \
    && rm -rf /var/lib/apt/lists/*

# Model downloads and compilation are independent. Cache weights across code changes.
FROM tools AS weights
COPY clinic-scribe/python/model_assets.py clinic-scribe/python/install_models.py ./python/
RUN python python/install_models.py && rm -f models/*.zip

FROM tools AS build
ENV CMAKE_ARGS="-DGGML_NATIVE=OFF -DGGML_AVX512=OFF" CMAKE_BUILD_PARALLEL_LEVEL=2
COPY clinic-scribe/python/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
FROM build AS tests
COPY clinic-scribe/python/*.py ./python/
RUN pip install --no-cache-dir httpx && python -m unittest discover -s python -v

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /usr/local /usr/local
COPY --from=weights /app/models ./models
COPY --from=tests /app/python/service.py /app/python/models.py /app/python/model_assets.py ./python/
ENV HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 PYTHONDONTWRITEBYTECODE=1 PORT=10000
USER 65534:65534
EXPOSE 10000
CMD ["python", "python/service.py"]
