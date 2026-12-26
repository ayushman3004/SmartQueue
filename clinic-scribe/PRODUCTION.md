# Deploying the consultation scribe on Render

Use the existing ServeQ Render web service for the API and Socket.IO. Add one [Render private service](https://render.com/docs/private-services) for speech and classification. The frontend never receives the private address or token.

## Configure the private service

1. Use [clinic-scribe/render.yaml](render.yaml) as the Blueprint path in the repository. It defines only the new private service. Check the existing API's workspace and region before sync. The Blueprint starts with Singapore and a paid 2 CPU, 4 GB instance. Change the region to match the API and confirm sizing and cost. See [Render private networking](https://render.com/docs/private-network) and the [Blueprint reference](https://render.com/docs/blueprint-spec).
2. Set a dedicated `SCRIBE_SERVICE_TOKEN` secret generated with `openssl rand -hex 32`. Share it only with the existing Render API. Do not reuse signing, encryption or other API keys. Do not put it in Git, logs, build arguments or Vite variables.
3. The Docker build installs and verifies the speech packs and GGUF. The service binds port 10000 after the models load. Copy its **Internal** address from Render into `SCRIBE_INTERNAL_ADDRESS` on the API, including the port and without a scheme or path. The API accepts the internal name `serveq-scribe` with an optional Render suffix. Use the generated name, never the public API or a public model URL.
4. Keep the private service inaccessible to the internet. Internal HTTP and WebSocket traffic uses Render's private network and a bearer token. Check network isolation, transport protection, logging and any data handling requirements for the clinic before enabling real visits. Disable capture of bodies, audio, tokens and transcripts in diagnostics, analytics, proxy logs and session replay.

## Configure and release the API and frontend

- Keep the existing `PRESCRIPTION_ENCRYPTION_KEY` stable on all API instances. A new installation needs a separate 32-byte hex key. Use a MongoDB replica set and verify the consultation and prescription unique indexes. Retain the existing session, HTTPS, CORS, trusted edge and shared rate-limit settings.
- Deploy the API with `Dockerfile.backend` and the private address and token. Keep `SCRIBE_CLINIC_ID` unset during setup. This disables clinical recording. Authenticated admin test clinics can preview fictional visits. The API's general `/ready` probe checks MongoDB independently of speech availability.
- Deploy the same revision on Vercel with `VITE_API_URL=https://api.serveq.tech`. Allow HTTPS and WSS to that host. Reload the dashboard. Hosted recordings require notice version 7 for speaker inference before review. The local preview uses version 8. Prior consent does not carry forward.
- Run `npm run check:scribe -- --live` in the Render API shell to check the private service without sending audio or text. The clinic ID check will remain pending until enrollment. Without `--live`, this checks configuration format only.
- Test a fictional visit through the admin workspace. Verify that an unconfigured service leaves the microphone disabled, notes work, no network request goes to a workstation, the transcript updates, speaker labels appear after stopping, manual corrections are preserved, pause and resume work, withdrawal stops capture and preview cannot issue a prescription.
- After clinic approval, set `SCRIBE_CLINIC_ID` to the approved clinic's 24-character lowercase Business ID and repeat the live check. Verify with synthetic visits and an assigned doctor before using real data. Test expiry, reassignment, speaker review, duplicate approval, encrypted history, patient access and service outages. Load-test inference with the expected concurrency.
- Deploy new private service versions explicitly. The existing Render API deploy hook only targets the API. Roll back incompatible releases together. Unset the clinic ID to stop clinical sessions. Remove the private service configuration to disable all recording including previews. Keep the prescription key intact.

## Automated checks

Run `npm run ci:frontend`. Set `SCRIBE_TEST_MONGO_URL` to an isolated replica set to include the recording integration test. The test uses a randomly named database and drops it on completion. Never target patient data. The Python service contract tests run in the Docker build and CI.
